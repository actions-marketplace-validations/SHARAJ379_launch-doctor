import type { FileFilter, ProjectContext, SourceFile } from '../project.js';
import type { Check, CheckOutput, Finding, Location } from '../types.js';
import { uniqueBy } from '../util.js';
import { importsOf, resolveImport } from '../routes.js';
import { appCode, at, emptyOutput, isRouteLike, notApplicable, serverCode, where } from './common.js';
import { signatureGaps, verifyFallbacks } from './webhook-fallback.js';

const OTHER_PROVIDERS: Record<string, string> = {
  '@polar-sh/sdk': 'Polar',
  dodopayments: 'Dodo Payments',
  '@paypal/paypal-js': 'PayPal',
  '@paypal/react-paypal-js': 'PayPal',
  '@paypal/checkout-server-sdk': 'PayPal',
  'cashfree-pg': 'Cashfree',
  '@cashfreepayments/cashfree-js': 'Cashfree',
};

const STRIPE_EVENTS_RE =
  /checkout\.session\.completed|invoice\.paid|invoice\.payment_succeeded|customer\.subscription\.(?:created|updated|deleted)|payment_intent\.succeeded|stripe-signature/i;

/**
 * Stripe's signature check, in every language Stripe has a library for:
 * stripe.webhooks.constructEvent (JS), stripe.Webhook.construct_event (Python), Stripe::Webhook.construct_event (Ruby),
 * Webhook::constructEvent (PHP), webhook.ConstructEvent (Go), Webhook.constructEvent (Java).
 */
const VERIFY_RE = /\bwebhooks?(?:\.|::)construct_?event(?:async)?\s*\(/i;
const READS_BODY =
  /\b(?:req|request|c\.req)\.(?:text|json|arrayBuffer|body|rawBody|raw|on)\b|\brawBody\b|\bbuffer\s*\(\s*req\b/;
/** A route call whose path names a webhook: app.post('/webhook', ...), router.post('/stripe/webhook', ...). */
const WEBHOOK_ROUTE_CALL = /\.(?:post|all|put|route|use)\s*\(\s*["'`]([^"'`]*webhook[^"'`]*)["'`]/i;
/** A webhook route that belongs to someone else, or code that already checks a signature its own way. */
const OTHER_WEBHOOK_PROVIDER =
  /clerk|github|svix|twilio|resend|sendgrid|mailgun|paddle|lemon|razorpay|shopify|slack|discord|supabase|vercel|paypal|plaid|zoom|telegram|whatsapp|facebook|meta|gitlab|bitbucket|paystack|flutterwave|mollie|square|adyen/i;
/** Real use of Stripe in a file: the package named, a client made, or a call on it. `stripeConnectId` is not. */
const STRIPE_IN_CODE = /["'`]stripe["'`]|\bnew\s+Stripe\b|\bStripe\s*\(|\bstripe\.\w+\.\w+/;
const STRIPE_IN_PATH = /(?:^|[/._-])stripe(?:[/._-]|$)/i;
const OWN_SIGNATURE_CHECK = /createHmac|timingSafeEqual|svix|x-hub-signature|verifySignature|isSignatureValid/i;

/**
 * Files that handle a webhook without ever naming a Stripe event: the route path says "webhook" (Express .post,
 * Fastify, Hono, app/api/.../webhook/route.ts, a router mounted at /webhook) and the code reads the request body.
 */
function webhookPathFiles(ctx: ProjectContext, server: FileFilter): { file: SourceFile; route: boolean }[] {
  const found = new Map<string, { file: SourceFile; route: boolean }>();
  const add = (file: SourceFile) => {
    if (!found.has(file.path)) found.set(file.path, { file, route: true });
  };
  for (const f of ctx.files) {
    if (!server(f)) continue;
    const code = ctx.codeOf(f);
    const call = WEBHOOK_ROUTE_CALL.exec(code);
    if (call && READS_BODY.test(code) && !OTHER_WEBHOOK_PROVIDER.test(call[1]!)) add(f);
    else if (/webhook/i.test(f.path) && isRouteLike(f) && READS_BODY.test(code)) {
      if (!OTHER_WEBHOOK_PROVIDER.test(f.path.replace(/stripe/gi, ''))) add(f);
    }
    // app.use('/webhook', stripeRouter): the handlers are in the file the router comes from.
    for (const m of code.matchAll(
      /\.use\s*\(\s*["'`][^"'`]*webhook[^"'`]*["'`]\s*,\s*(?:[\w.()]+\s*,\s*)*([A-Za-z_$][\w$]*)\s*\)/gi,
    )) {
      const imp = importsOf(code).find((i) => i.names.includes(m[1]!) && i.spec.startsWith('.'));
      const target = imp ? resolveImport(ctx, f, imp.spec) : null;
      if (target && server(target) && READS_BODY.test(ctx.codeOf(target))) add(target);
    }
  }
  return (
    [...found.values()]
      .map((x) => x.file)
      // The file itself has to be about Stripe: a project that takes payments also has webhooks for Cloudflare, HubSpot
      // and others, and the route path alone does not say whose they are.
      .filter((f) => STRIPE_IN_CODE.test(ctx.codeOf(f)) || STRIPE_IN_PATH.test(f.path))
      .filter((f) => !OWN_SIGNATURE_CHECK.test(ctx.codeOf(f)))
      .map((file) => ({ file, route: true }))
  );
}

const SIGNATURE_PASSED = 'Stripe webhooks check the signature, so fake "payment succeeded" messages are rejected';

/**
 * The body is read as JSON before the signature check. Judged check by check, by the last body read before each one:
 * a file holding several examples (one reading req.json(), another req.text()) is not one webhook.
 */
function jsonBeforeVerify(content: string): boolean {
  const reads = [...content.matchAll(/\b(?:req|request)\.(json|text|arrayBuffer)\s*\(\s*\)/g)];
  if (!reads.some((r) => r[1] === 'json')) return false;
  const checks = [...content.matchAll(new RegExp(VERIFY_RE.source, `${VERIFY_RE.flags}g`))];
  if (!checks.length) return true; // the check is somewhere we cannot see (a helper): any JSON read is suspect
  return checks.some((c) => reads.filter((r) => r.index < c.index).at(-1)?.[1] === 'json');
}

function parsesJsonFirst(path: string, content: string): boolean {
  const parsesJson = jsonBeforeVerify(content);
  const pagesApiWithParser = /(^|\/)pages\/api\//.test(path) && !/bodyParser\s*:\s*false/.test(content);
  return parsesJson || pagesApiWithParser;
}

/**
 * Does this file run on Deno (a Supabase Edge Function, or code that uses Deno's APIs or imports)? There,
 * stripe.webhooks.constructEvent throws ("SubtleCryptoProvider cannot be used in a synchronous context") and
 * process.env is not how settings are read, so the fix prompt follows Supabase's official Stripe webhook example.
 */
export function isDenoFile(path: string, content: string): boolean {
  return (
    /(^|\/)supabase\/functions\//.test(path) ||
    /\bDeno\.(?:serve|env)\b|from\s+["'](?:npm:|jsr:|https:\/\/(?:esm\.sh|deno\.land)\/)/.test(content)
  );
}

/** The signature check for a Deno webhook, as in https://supabase.com/docs/guides/functions/examples/stripe-webhooks */
const DENO_VERIFY =
  'Create the provider once with "const cryptoProvider = Stripe.createSubtleCryptoProvider();", then verify with ' +
  '"await stripe.webhooks.constructEventAsync(body, signature, Deno.env.get(\'STRIPE_WEBHOOK_SECRET\')!, undefined, cryptoProvider)", ' +
  'where body is "await req.text()" and signature is req.headers.get("stripe-signature"). ' +
  'Use the async version with the Web Crypto provider and read settings with Deno.env.get: the synchronous version throws on Deno';

function unverifiedFinding(loc: Location, deno = false): Finding {
  if (deno) {
    const supabase = /(^|\/)supabase\/functions\//.test(loc.file);
    return {
      ...unverifiedFinding(loc),
      fixPrompt:
        `My Stripe webhook handler (${where(loc)}) runs on Deno${supabase ? ' as a Supabase Edge Function' : ''} and does not verify the Stripe signature. Please update it to:\n` +
        `1. Read the raw request body with "const body = await req.text()" (not req.json()).\n` +
        `2. ${DENO_VERIFY}.\n` +
        `3. Return a 400 response if verification fails, and only handle the event after it passes.\n` +
        `4. Make the handler safe if Stripe sends the same event twice (check whether the order was already processed).\n` +
        (supabase
          ? `Store the signing secret with "supabase secrets set STRIPE_WEBHOOK_SECRET=..." and deploy the function with --no-verify-jwt, because Stripe's requests carry a Stripe signature, not a Supabase login. Follow Supabase's example: https://supabase.com/docs/guides/functions/examples/stripe-webhooks\n`
          : '') +
        `Tell me where to find the webhook signing secret in the Stripe dashboard and how to test with the Stripe CLI.`,
    };
  }
  return {
    id: 'stripe-webhook-unverified',
    severity: 'critical',
    title: "Your Stripe webhook doesn't check that messages really come from Stripe",
    display: {
      title: "Anyone can fake a Stripe payment: your webhook doesn't check signatures",
      reason: 'fake "payment succeeded" messages are accepted',
    },
    why: 'Anyone can send a fake "payment succeeded" message to your webhook URL and get your product for free. Stripe signs every webhook; your code has to verify that signature.',
    location: loc,
    fixPrompt:
      `My Stripe webhook handler (${where(loc)}) does not verify the Stripe signature. Please update it to:\n` +
      `1. Read the raw request body (not parsed JSON).\n` +
      `2. Verify it with stripe.webhooks.constructEvent(rawBody, the "stripe-signature" header, process.env.STRIPE_WEBHOOK_SECRET).\n` +
      `3. Return a 400 error if verification fails, and only handle the event after it passes.\n` +
      `4. Make the handler safe if Stripe sends the same event twice (check whether the order was already processed).\n` +
      `Tell me where to find the webhook signing secret in the Stripe dashboard and how to test with the Stripe CLI.`,
  };
}

const GLOBAL_JSON_PARSER = /\.use\s*\(\s*(?:["'`][^"'`]*["'`]\s*,\s*)?(?:express|bodyParser)\.json\s*\(/;

/**
 * Is a webhook verified? Yes when its code runs the check itself, or calls a helper that does
 * (an exported function in a non-route file, like lib/webhooks.ts).
 */
function verifier(ctx: ProjectContext, server: FileFilter, verifyRe: RegExp) {
  const verified = ctx.findCode(verifyRe, server);
  const names = new Set<string>();
  const helperFiles = uniqueBy(verified, (m) => m.file.path)
    .map((m) => m.file)
    .filter((f) => !isRouteLike(f));
  for (const f of helperFiles) {
    for (const h of ctx.codeOf(f).matchAll(/export\s+(?:async\s+)?function\s+(\w+)|export\s+const\s+(\w+)\s*=/g)) {
      names.add((h[1] ?? h[2])!);
    }
  }
  const helperRe = names.size ? new RegExp(`\\b(?:${[...names].join('|')})\\s*\\(`) : null;
  return {
    matches: verified,
    test: (content: string) => verifyRe.test(content) || (helperRe?.test(content) ?? false),
  };
}

/** The signature covers the exact raw text, so verifying JSON.stringify(parsedBody) fails for real webhooks. */
const SIGNS_PARSED_JSON = /(?:\.update|unmarshal|isSignatureValid)\s*\(\s*JSON\.stringify\s*\(/;

interface WebhookProvider {
  name: string;
  prefix: string;
  /** Code that handles this provider's webhooks (event names, signature header). */
  /** `path` helps when the code itself never names the provider (an unverified handler often doesn't import its SDK). */
  isWebhookCode: (content: string, path: string) => boolean;
  /** What to point at in a webhook file: an event name or the signature header. */
  locate: RegExp;
  verify: RegExp;
  unverifiedFix: (loc: Location) => string;
  parsedFix: (loc: Location) => string;
  noWebhookFix: string;
}

const LEMON_EVENTS_RE =
  /\b(?:order_(?:created|refunded)|subscription_(?:created|updated|cancelled|resumed|expired|paused|unpaused|payment_(?:success|failed|recovered|refunded))|license_key_(?:created|updated))\b|meta\.event_name/;

const LEMON_SQUEEZY: WebhookProvider = {
  name: 'Lemon Squeezy',
  prefix: 'lemonsqueezy',
  isWebhookCode: (c) => LEMON_EVENTS_RE.test(c) || (/x-signature/i.test(c) && /lemon[\s_-]?squeezy/i.test(c)),
  locate: new RegExp(`${LEMON_EVENTS_RE.source}|x-signature`, 'i'),
  verify: /createHmac\s*\(\s*["'`]sha256["'`]|crypto\.subtle\.(?:verify|sign)\s*\(/,
  unverifiedFix: (loc) =>
    `My Lemon Squeezy webhook handler (${where(loc)}) does not check the X-Signature header. Please update it to:\n` +
    `1. Read the raw request body as text (not parsed JSON).\n` +
    `2. Compute an HMAC-SHA256 hex digest of that raw body with process.env.LEMONSQUEEZY_WEBHOOK_SECRET.\n` +
    `3. Compare it with the X-Signature header using crypto.timingSafeEqual, and return 401 if they differ.\n` +
    `4. Only then handle the event (meta.event_name), and make it safe if the same event arrives twice.\n` +
    `Tell me where to set the signing secret (Lemon Squeezy → Settings → Webhooks) and how to send a test event.`,
  parsedFix: (loc) =>
    `In ${where(loc)} my Lemon Squeezy webhook computes its signature over JSON.stringify of the parsed body. The signature is made over the exact raw text, so real webhooks fail the check. ` +
    `Please read the raw body with "await request.text()" (or express.raw on this route), compute the HMAC-SHA256 of that text with LEMONSQUEEZY_WEBHOOK_SECRET, compare it with X-Signature using timingSafeEqual, and only parse the JSON afterwards.`,
  noWebhookFix:
    `My app sells through Lemon Squeezy but has no webhook. Please add a webhook endpoint that: reads the raw body and checks the X-Signature header (an HMAC-SHA256 of the raw body with LEMONSQUEEZY_WEBHOOK_SECRET, compared with timingSafeEqual); ` +
    `handles order_created (give the customer access), subscription_updated, subscription_cancelled and subscription_expired (change or remove access) and subscription_payment_failed; ` +
    `and is safe if the same event arrives twice. Move any "unlock the feature" logic from the thank-you page into this webhook. Explain how to register it in Lemon Squeezy → Settings → Webhooks.`,
};

const PADDLE_EVENTS_RE =
  /paddle-signature|webhooks\.unmarshal|isSignatureValid|EventName\.\w+|\b(?:transaction|subscription|customer|adjustment)\.(?:completed|paid|created|updated|canceled|activated|past_due|payment_failed|trialing|resumed|paused)\b/i;

const PADDLE: WebhookProvider = {
  name: 'Paddle',
  prefix: 'paddle',
  isWebhookCode: (c, path) => PADDLE_EVENTS_RE.test(c) && (/paddle/i.test(c) || /paddle/i.test(path)),
  locate: PADDLE_EVENTS_RE,
  verify:
    /webhooks\.unmarshal\s*\(|\.isSignatureValid\s*\(|createHmac\s*\(\s*["'`]sha256["'`]|crypto\.subtle\.(?:verify|sign)\s*\(/,
  unverifiedFix: (loc) =>
    `My Paddle webhook handler (${where(loc)}) does not check the Paddle-Signature header. Please update it to:\n` +
    `1. Read the raw request body as text (not parsed JSON).\n` +
    `2. Verify it with paddle.webhooks.unmarshal(rawBody, process.env.PADDLE_WEBHOOK_SECRET, signature) from @paddle/paddle-node-sdk, where signature is the "paddle-signature" header.\n` +
    `3. Return 400 if verification fails, and only handle the event after it passes.\n` +
    `4. Make the handler safe if Paddle sends the same event twice (check the event id or whether the order was already processed).\n` +
    `Tell me where to find the webhook secret key (Paddle → Developer tools → Notifications) and how to send a test event.`,
  parsedFix: (loc) =>
    `In ${where(loc)} my Paddle webhook verifies the signature over JSON.stringify of the parsed body. Paddle signs the exact raw text, so real webhooks fail the check. ` +
    `Please read the raw body with "await request.text()" (or express.raw on this route), pass that text to paddle.webhooks.unmarshal with the paddle-signature header and PADDLE_WEBHOOK_SECRET, and use the event it returns.`,
  noWebhookFix:
    `My app takes payments with Paddle but has no webhook. Please add a webhook endpoint that: verifies the paddle-signature header with paddle.webhooks.unmarshal(rawBody, PADDLE_WEBHOOK_SECRET, signature); ` +
    `handles transaction.completed (give the customer access), subscription.updated and subscription.canceled (change or remove access) and transaction.payment_failed; ` +
    `and is safe if the same event arrives twice. Move any "unlock the feature" logic from the success page into this webhook. Explain how to add a notification destination in Paddle → Developer tools → Notifications.`,
};

/** Signature checks for Lemon Squeezy and Paddle webhooks, the same way as for Stripe. */
function checkWebhooks(ctx: ProjectContext, out: CheckOutput, server: FileFilter, p: WebhookProvider): void {
  const hints = ctx.files.filter((f) => server(f) && p.isWebhookCode(ctx.codeOf(f), f.path));
  const routes = hints.filter((f) => isRouteLike(f) && READS_BODY.test(f.content));
  const v = verifier(ctx, server, p.verify);
  /** The first line in a file that matches, or just the file. */
  const pointAt = (file: SourceFile, re: RegExp): Location => {
    const m = ctx.findCode(re, (x) => x.path === file.path, 1)[0];
    return m ? at(m) : { file: file.path };
  };
  const unverified = (loc: Location): Finding => ({
    id: `${p.prefix}-webhook-unverified`,
    severity: 'critical',
    title: `Your ${p.name} webhook doesn't check that messages really come from ${p.name}`,
    display: {
      title: `Anyone can fake a ${p.name} payment: your webhook doesn't check signatures`,
      reason: 'fake "payment succeeded" messages are accepted',
    },
    why: `Anyone can send a fake "payment succeeded" message to your webhook URL and get your product for free. ${p.name} signs every webhook; your code has to check that signature.`,
    location: loc,
    fixPrompt: p.unverifiedFix(loc),
  });
  const parsed = (loc: Location): Finding => ({
    id: `${p.prefix}-webhook-parsed-body`,
    severity: 'warning',
    title: `${p.name} webhook checks the signature of re-encoded JSON instead of the raw body`,
    why: `${p.name} signs the exact text it sends. JSON.stringify of the parsed body is never quite the same text, so every real webhook fails the check: customers pay, but your app never finds out.`,
    location: loc,
    fixPrompt: p.parsedFix(loc),
  });
  if (routes.length) {
    const bad = routes.filter((f) => !v.test(ctx.codeOf(f)));
    for (const f of bad) out.findings.push(unverified(pointAt(f, p.locate)));
    for (const f of routes) {
      if (!bad.includes(f) && SIGNS_PARSED_JSON.test(ctx.codeOf(f))) {
        out.findings.push(parsed(pointAt(f, SIGNS_PARSED_JSON)));
      }
    }
    if (!bad.length) out.passed.push(`${p.name} webhooks check the signature, so fake payment messages are rejected`);
  } else if (v.matches.length && hints.length) {
    out.passed.push(`${p.name} webhooks check the signature, so fake payment messages are rejected`);
  } else if (hints.length) {
    out.findings.push(unverified(pointAt(hints[0]!, p.locate)));
  } else {
    out.findings.push({
      id: `${p.prefix}-no-webhook`,
      severity: 'warning',
      title: `No ${p.name} webhook found`,
      why: `If you unlock features from the "thank you" page, customers who close the tab after paying get nothing, and people who cancel or whose card fails keep access. Webhooks tell your server what really happened.`,
      fixPrompt: p.noWebhookFix,
    });
  }
}

function parsedBodyFinding(loc: Location, globalParser = false, deno = false): Finding {
  if (deno && !globalParser) {
    return {
      ...parsedBodyFinding(loc),
      fixPrompt:
        `In ${where(loc)} my Stripe webhook runs on Deno and parses the request body as JSON before checking the signature. ` +
        `Please change it to read the raw body with "const body = await req.text()" and pass that to the check. ${DENO_VERIFY}. ` +
        `Then show me how to test it with "stripe listen --forward-to".`,
    };
  }
  return {
    id: 'stripe-webhook-parsed-body',
    severity: 'warning',
    title: globalParser
      ? 'A global JSON body parser runs before your Stripe webhook'
      : 'Stripe webhook reads the body as JSON before checking the signature',
    why: 'The signature check needs the exact raw text Stripe sent. If the body is parsed as JSON first, every real webhook fails — customers pay, but your app never finds out.',
    location: loc,
    fixPrompt: globalParser
      ? `In ${where(loc)} my Express app parses every request body as JSON (app.use(express.json())), so my Stripe webhook never gets the raw body it needs for stripe.webhooks.constructEvent. ` +
        `Please register the webhook route with express.raw({ type: "application/json" }) BEFORE the global express.json() line (or skip JSON parsing for that path), ` +
        `pass the raw body to constructEvent, and show me how to test it with "stripe listen --forward-to".`
      : `In ${where(loc)} my Stripe webhook parses the request body as JSON before calling stripe.webhooks.constructEvent. ` +
        `Please change it to read the raw body (for Next.js App Router: "const body = await req.text()"; for Pages Router: disable bodyParser and read the raw buffer; for Express: use express.raw({ type: "application/json" }) on this route only) ` +
        `and pass that raw body to constructEvent. Then show me how to test it with "stripe listen --forward-to".`,
  };
}

export const paymentsCheck: Check = {
  id: 'payments',
  name: 'Payments',
  weight: 3,
  ids: [
    'stripe-webhook-unverified',
    'stripe-webhook-parsed-body',
    'stripe-no-webhook',
    'razorpay-unverified',
    'lemonsqueezy-webhook-unverified',
    'lemonsqueezy-webhook-parsed-body',
    'lemonsqueezy-no-webhook',
    'paddle-webhook-unverified',
    'paddle-webhook-parsed-body',
    'paddle-no-webhook',
    'webhook-verify-fallback',
    'webhook-missing-signature-fallback',
    'other-provider-webhooks',
    'live-test-purchase',
    'failed-and-cancelled',
  ],
  run(ctx) {
    const server = serverCode(ctx);
    const stripeServer = ctx.uses('stripe');
    const stripeClient = ctx.usesAny(['@stripe/stripe-js', '@stripe/react-stripe-js']);
    const stripeLinks = ctx.find(/https:\/\/buy\.stripe\.com\//, appCode, 1).length > 0;
    const razorpay = ctx.uses('razorpay') || ctx.find(/checkout\.razorpay\.com/, appCode, 1).length > 0;
    const lemon =
      ctx.uses('@lemonsqueezy/lemonsqueezy.js') ||
      ctx.find(/\.lemonsqueezy\.com\/(?:checkout|buy)\/|api\.lemonsqueezy\.com/, appCode, 1).length > 0;
    const paddle =
      ctx.usesAny(['@paddle/paddle-node-sdk', '@paddle/paddle-js']) ||
      ctx.find(/cdn\.paddle\.com\/paddle\//, appCode, 1).length > 0;
    const others = [
      ...new Set(
        Object.entries(OTHER_PROVIDERS)
          .filter(([pkg]) => ctx.uses(pkg))
          .map(([, name]) => name),
      ),
    ];

    // A webhook that ignores a failed signature check counts whoever sends it.
    const fallbacks = [...verifyFallbacks(ctx, server), ...signatureGaps(ctx, server)];
    const paying = stripeServer || stripeClient || stripeLinks || razorpay || lemon || paddle || others.length > 0;
    if (!paying && !fallbacks.length) return notApplicable('No payment provider found');
    const out = emptyOutput();
    out.findings.push(...fallbacks.map((f) => f.finding));

    // ---- Stripe ----
    if (stripeServer || stripeClient || stripeLinks) {
      const verified = ctx.findCode(VERIFY_RE, server);
      const eventHints = ctx.find(STRIPE_EVENTS_RE, server);

      // Helpers that wrap constructEvent (e.g. lib/stripe.ts exporting verifyStripeWebhook) count as verification
      // when a route calls them.
      const helperNames = new Set<string>();
      const helperFiles = uniqueBy(verified, (m) => m.file.path)
        .map((m) => m.file)
        .filter((f) => !isRouteLike(f));
      for (const f of helperFiles) {
        for (const h of ctx.codeOf(f).matchAll(/export\s+(?:async\s+)?function\s+(\w+)|export\s+const\s+(\w+)\s*=/g)) {
          helperNames.add((h[1] ?? h[2])!);
        }
      }
      const helperRe = helperNames.size ? new RegExp(`\\b(?:${[...helperNames].join('|')})\\s*\\(`) : null;
      const isVerified = (content: string) => VERIFY_RE.test(content) || (helperRe?.test(content) ?? false);

      // Every route that reads a request body and talks about Stripe events is checked on its own.
      const webhookRoutes = uniqueBy(eventHints, (m) => m.file.path).filter(
        (m) => isRouteLike(m.file) && READS_BODY.test(m.file.content),
      );

      // Handlers that only the route path gives away (no event name in the code), when the project uses Stripe.
      const named = new Set(webhookRoutes.map((m) => m.file.path));
      const lookAlikes = webhookPathFiles(ctx, server).filter((x) => !named.has(x.file.path));
      const pathHints = stripeServer ? lookAlikes.filter((x) => !isVerified(ctx.codeOf(x.file))) : [];

      if (webhookRoutes.length) {
        const unverified = webhookRoutes.filter((m) => !isVerified(ctx.codeOf(m.file)));
        for (const m of unverified)
          out.findings.push(unverifiedFinding(at(m), isDenoFile(m.file.path, m.file.content)));
        for (const m of webhookRoutes) {
          if (unverified.includes(m)) continue;
          if (parsesJsonFirst(m.file.path, ctx.codeOf(m.file)))
            out.findings.push(parsedBodyFinding(at(m), false, isDenoFile(m.file.path, m.file.content)));
        }
        if (!unverified.length) out.passed.push(SIGNATURE_PASSED);
      } else if (verified.length) {
        out.passed.push(SIGNATURE_PASSED);
        for (const v of uniqueBy(verified, (m) => m.file.path)) {
          if (parsesJsonFirst(v.file.path, ctx.codeOf(v.file)))
            out.findings.push(parsedBodyFinding(at(v), false, isDenoFile(v.file.path, v.file.content)));
        }
      } else if (eventHints.length) {
        out.findings.push(
          unverifiedFinding(at(eventHints[0]!), isDenoFile(eventHints[0]!.file.path, eventHints[0]!.file.content)),
        );
      }

      for (const { file } of pathHints) {
        const m = ctx.findCode(WEBHOOK_ROUTE_CALL, (x) => x.path === file.path, 1)[0];
        out.findings.push(unverifiedFinding(m ? at(m) : { file: file.path }, isDenoFile(file.path, file.content)));
      }
      if (pathHints.length) out.passed = out.passed.filter((p) => p !== SIGNATURE_PASSED);

      // A global JSON body parser (Express) eats the raw body before any webhook route sees it.
      if (verified.length || eventHints.length || pathHints.length) {
        // express.json({ verify: (req, res, buf) => { req.rawBody = buf } }) keeps the raw body on purpose: Stripe's own samples do this.
        const globalJson = ctx
          .find(GLOBAL_JSON_PARSER, server)
          .filter((m) => !/\bverify\s*:/.test(m.file.content.slice(m.index, m.index + 600)))[0];
        const rawUsed = ctx.find(/\b(?:express|bodyParser)\.raw\s*\(/, server, 1).length > 0;
        if (globalJson && !rawUsed) out.findings.push(parsedBodyFinding(at(globalJson), true));
      }

      if (!verified.length && !eventHints.length && !pathHints.length) {
        // A route that looks like a webhook exists but could not be tied to Stripe: do not say there is none.
        const lookAlike = ctx.files.find(
          (f) => server(f) && (WEBHOOK_ROUTE_CALL.test(ctx.codeOf(f)) || (isRouteLike(f) && /webhook/i.test(f.path))),
        );
        out.findings.push({
          id: 'stripe-no-webhook',
          severity: 'warning',
          title: lookAlike
            ? `Can't tell whether the webhook route in ${lookAlike.path} is for Stripe`
            : 'No Stripe webhook found',
          why: 'If you unlock features from the "thank you" page, customers who close the tab after paying get nothing, and people who cancel or whose card fails keep access. Webhooks tell your server what really happened.',
          fixPrompt:
            `My app takes payments with Stripe but has no webhook. Please add a webhook endpoint that: verifies the signature with stripe.webhooks.constructEvent using the raw body and STRIPE_WEBHOOK_SECRET; ` +
            `handles checkout.session.completed (give the customer access), customer.subscription.updated / customer.subscription.deleted (change or remove access) and invoice.payment_failed; ` +
            `and is safe if the same event arrives twice. Move any "unlock the feature" logic from the success page into this webhook. Explain how to register it in the Stripe dashboard.`,
        });
      }
    }

    // ---- Razorpay ----
    if (razorpay) {
      const verified =
        ctx.findCode(/validateWebhookSignature|validatePaymentVerification/, server, 1).length > 0 ||
        ctx.files.some(
          (f) =>
            server(f) &&
            /razorpay_signature|x-razorpay-signature/i.test(ctx.codeOf(f)) &&
            /createHmac/.test(ctx.codeOf(f)),
        );
      if (verified) {
        out.passed.push('Razorpay payments are verified on the server');
      } else {
        const m = ctx.find(/razorpay_payment_id|razorpay/i, appCode, 1)[0];
        out.findings.push({
          id: 'razorpay-unverified',
          severity: 'critical',
          title: "Razorpay payments aren't verified on your server",
          display: {
            title: "Anyone can fake a Razorpay payment: payments aren't verified on your server",
            reason: "Razorpay's signature is never checked",
          },
          why: "Without checking Razorpay's signature on your server, someone can fake a successful payment from their browser and get your product without paying.",
          location: m ? at(m) : undefined,
          fixPrompt:
            `My app uses Razorpay but never verifies payments on the server. Please: after checkout, send razorpay_order_id, razorpay_payment_id and razorpay_signature to a server route ` +
            `and verify them with validatePaymentVerification from "razorpay/dist/utils/razorpay-utils" (or an HMAC-SHA256 of "order_id|payment_id" using RAZORPAY_KEY_SECRET). ` +
            `Only mark the order as paid if it matches. Also add a webhook route that checks the X-Razorpay-Signature header with validateWebhookSignature and RAZORPAY_WEBHOOK_SECRET.`,
        });
      }
    }

    // ---- Lemon Squeezy and Paddle ----
    if (lemon) checkWebhooks(ctx, out, server, LEMON_SQUEEZY);
    if (paddle) checkWebhooks(ctx, out, server, PADDLE);

    if (others.length) {
      out.manual.push({
        id: 'other-provider-webhooks',
        title: `Make sure your ${others.join(' / ')} webhooks verify their signature`,
        how: 'Every payment provider signs its webhooks. Your server must check that signature before giving anyone access, or payments can be faked.',
      });
    }

    // Never say a provider's webhooks check the signature when one of them ignores the answer.
    for (const f of fallbacks) {
      out.passed = out.passed.filter((line) => !f.provider || !line.startsWith(f.provider));
    }
    if (!paying) return out;

    out.manual.push(
      {
        id: 'live-test-purchase',
        title: 'Make one real purchase in live mode, then refund it',
        how: 'Test mode hides problems with live keys, live webhooks and tax settings. Buy your own product with a real card once after deploying.',
      },
      {
        id: 'failed-and-cancelled',
        title: 'Check what happens when a payment fails or a subscription is cancelled',
        how: 'Use test cards that decline (e.g. 4000 0000 0000 0002 on Stripe) and cancel a test subscription. The user should lose access, and nothing should crash.',
      },
    );

    return out;
  },
};
