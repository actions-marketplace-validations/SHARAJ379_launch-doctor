import { createHash } from 'node:crypto';
import {
  isCodeFile,
  isTestPath,
  isEnvPath,
  isRealEnvPath,
  type Match,
  type ProjectContext,
  type SourceFile,
} from '../project.js';
import type { Check, Finding, FindingDisplay, Location, Severity } from '../types.js';
import { decodeJwtPayload, lineTextAt, looksLikePlaceholder, mask } from '../util.js';
import { at, emptyOutput, noteCut, where } from './common.js';
import { signingLiterals } from './signing-calls.js';

interface KeyPattern {
  id: string;
  name: string;
  re: RegExp;
  severity: Severity;
  envName: string;
  rotate: string;
  /**
   * For prefixes that also show up in normal text (like "sk-" in URL slugs):
   * "mixed" needs upper case, lower case and a digit; "digits-letters" needs both.
   */
  mustLookRandom?: 'mixed' | 'digits-letters';
}

function looksRandom(value: string, kind: 'mixed' | 'digits-letters'): boolean {
  const hasDigit = /\d/.test(value);
  if (kind === 'digits-letters') return hasDigit && /[a-z]/i.test(value);
  return hasDigit && /[A-Z]/.test(value) && /[a-z]/.test(value);
}

const KEY_PATTERNS: KeyPattern[] = [
  {
    id: 'stripe-live-key',
    name: 'Stripe live secret key',
    re: /\b[sr]k_live_[0-9a-zA-Z]{20,}/g,
    severity: 'critical',
    envName: 'STRIPE_SECRET_KEY',
    rotate: 'Stripe Dashboard → Developers → API keys → Roll key',
  },
  {
    id: 'stripe-test-key',
    name: 'Stripe test secret key',
    re: /\bsk_test_[0-9a-zA-Z]{20,}/g,
    severity: 'warning',
    envName: 'STRIPE_SECRET_KEY',
    rotate: 'Stripe Dashboard → Developers → API keys → Roll key',
  },
  {
    id: 'anthropic-key',
    name: 'Anthropic API key',
    re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
    severity: 'critical',
    envName: 'ANTHROPIC_API_KEY',
    rotate: 'console.anthropic.com → Settings → API keys',
  },
  {
    id: 'openrouter-key',
    name: 'OpenRouter API key',
    re: /\bsk-or-v1-[A-Za-z0-9]{40,}/g,
    severity: 'critical',
    envName: 'OPENROUTER_API_KEY',
    rotate: 'openrouter.ai → Keys',
    mustLookRandom: 'digits-letters',
  },
  {
    id: 'openai-key',
    name: 'OpenAI API key',
    re: /\bsk-(?!ant-|or-v1-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g,
    severity: 'critical',
    envName: 'OPENAI_API_KEY',
    rotate: 'platform.openai.com → API keys',
    mustLookRandom: 'mixed',
  },
  {
    id: 'supabase-secret-key',
    name: 'Supabase secret key',
    re: /\bsb_secret_[A-Za-z0-9_-]{20,}/g,
    severity: 'critical',
    envName: 'SUPABASE_SECRET_KEY',
    rotate: 'Supabase → Project Settings → API Keys',
  },
  {
    id: 'stripe-webhook-secret',
    name: 'Stripe webhook signing secret',
    re: /\bwhsec_[A-Za-z0-9]{24,}/g,
    severity: 'critical',
    envName: 'STRIPE_WEBHOOK_SECRET',
    rotate: 'Stripe Dashboard → Developers → Webhooks → Roll secret',
  },
  {
    id: 'groq-key',
    name: 'Groq API key',
    re: /\bgsk_[A-Za-z0-9]{40,}/g,
    severity: 'critical',
    envName: 'GROQ_API_KEY',
    rotate: 'console.groq.com → API Keys',
  },
  {
    id: 'huggingface-token',
    name: 'Hugging Face token',
    re: /\bhf_[A-Za-z0-9]{30,}/g,
    severity: 'critical',
    envName: 'HF_TOKEN',
    rotate: 'huggingface.co → Settings → Access Tokens',
    mustLookRandom: 'mixed',
  },
  {
    id: 'aws-key',
    name: 'AWS access key',
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    severity: 'critical',
    envName: 'AWS_ACCESS_KEY_ID',
    rotate: 'AWS Console → IAM → Users → Security credentials',
  },
  {
    id: 'github-token',
    name: 'GitHub token',
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/g,
    severity: 'critical',
    envName: 'GITHUB_TOKEN',
    rotate: 'github.com → Settings → Developer settings → Personal access tokens',
  },
  {
    id: 'slack-token',
    name: 'Slack token',
    re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
    severity: 'critical',
    envName: 'SLACK_TOKEN',
    rotate: 'api.slack.com → Your apps → OAuth & Permissions',
  },
  {
    id: 'sendgrid-key',
    name: 'SendGrid API key',
    re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
    severity: 'critical',
    envName: 'SENDGRID_API_KEY',
    rotate: 'SendGrid → Settings → API Keys',
  },
  {
    id: 'resend-key',
    name: 'Resend API key',
    re: /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/g,
    severity: 'critical',
    envName: 'RESEND_API_KEY',
    rotate: 'resend.com → API Keys',
    mustLookRandom: 'mixed',
  },
  {
    // The shape of every Google API key. Which ones are secret depends on what is around them (see googleKeyUse).
    id: 'google-api-key',
    name: 'Google AI (Gemini) API key',
    re: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g,
    severity: 'critical',
    envName: 'GEMINI_API_KEY',
    rotate: 'aistudio.google.com → API keys (or Google Cloud → APIs & Services → Credentials)',
  },
  {
    id: 'private-key',
    name: 'private key',
    // After the header: real line breaks, or the escaped ones of a key written on one line in a string ("\n", or "\r\n"
    // as in OWASP Juice Shop's lib/insecurity.ts).
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----(?:\\r|\\n|\s)+[A-Za-z0-9+/=]{40,}/g,
    severity: 'critical',
    envName: 'PRIVATE_KEY',
    rotate: 'wherever this key was created (Google Cloud, Firebase, Apple, etc.)',
  },
  {
    id: 'paddle-live-key',
    name: 'Paddle live API key',
    re: /\bpdl_live_apikey_[A-Za-z0-9_]{30,}/g,
    severity: 'critical',
    envName: 'PADDLE_API_KEY',
    rotate: 'Paddle → Developer tools → Authentication → API keys',
  },
  {
    id: 'paddle-sandbox-key',
    name: 'Paddle sandbox API key',
    re: /\bpdl_sdbx_apikey_[A-Za-z0-9_]{30,}/g,
    severity: 'warning',
    envName: 'PADDLE_API_KEY',
    rotate: 'Paddle sandbox → Developer tools → Authentication → API keys',
  },
  {
    id: 'convex-deploy-key',
    name: 'Convex deploy key',
    re: /\b(?:prod|preview|dev):[a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9-]+)?\|[A-Za-z0-9+/=_-]{30,}/g,
    severity: 'critical',
    envName: 'CONVEX_DEPLOY_KEY',
    rotate: 'Convex dashboard → your deployment → Settings → Deploy keys',
    mustLookRandom: 'mixed',
  },
  {
    // Appwrite keys are long hex strings (newer ones start with "standard_"); passed to setKey() they are unmistakable.
    id: 'appwrite-api-key',
    name: 'Appwrite API key',
    re: /(?<=\.setKey\(\s*["'`])(?:standard_)?[a-f0-9]{64,}(?=["'`])|\bstandard_[a-f0-9]{64,}/g,
    severity: 'critical',
    envName: 'APPWRITE_API_KEY',
    rotate: 'Appwrite Console → your project → Overview → Integrations → API keys',
    mustLookRandom: 'digits-letters',
  },
];

/**
 * Clerk secret keys use the same sk_live_ / sk_test_ prefixes as Stripe. A key is Clerk's when
 * its line says so (CLERK_SECRET_KEY, clerkClient...) or when the app uses Clerk and not Stripe.
 */
const CLERK_KEYS: Record<string, KeyPattern> = {
  'stripe-live-key': {
    id: 'clerk-secret-key',
    name: 'Clerk secret key',
    re: /\bsk_live_[0-9a-zA-Z]{20,}/g,
    severity: 'critical',
    envName: 'CLERK_SECRET_KEY',
    rotate: 'Clerk Dashboard → API keys → Secret keys',
  },
  'stripe-test-key': {
    id: 'clerk-test-secret-key',
    name: 'Clerk development secret key',
    re: /\bsk_test_[0-9a-zA-Z]{20,}/g,
    severity: 'warning',
    envName: 'CLERK_SECRET_KEY',
    rotate: 'Clerk Dashboard → API keys → Secret keys (development instance)',
  },
};

const STRIPE_PACKAGES = ['stripe', '@stripe/stripe-js', '@stripe/react-stripe-js'];

/** The pattern to report a match as: Stripe's, unless the key turns out to be Clerk's. */
function keyKind(ctx: ProjectContext, p: KeyPattern, m: Match): KeyPattern {
  const clerk = CLERK_KEYS[p.id];
  if (!clerk || !m.match[0].startsWith('sk_')) return p;
  const line = lineTextAt(m.file.content, m.index);
  if (/clerk/i.test(line)) return clerk;
  if (/stripe/i.test(line)) return p;
  return ctx.uses('@clerk/') && !ctx.usesAny(STRIPE_PACKAGES) ? clerk : p;
}

const GEMINI_CODE = /GoogleGenAI|GoogleGenerativeAI|generativelanguage|generativeai|\bgenai\b|GEMINI|@google\/genai/i;
/** What a Firebase web config holds next to its apiKey, which is public by design. */
const FIREBASE_CONFIG =
  /authDomain|projectId|storageBucket|messagingSenderId|measurementId|google_app_id|GOOGLE_APP_ID|mobilesdk_app_id/;
const BROWSER_GOOGLE = /MAP|FIREBASE|RECAPTCHA|YOUTUBE|ANALYTICS/i;

/**
 * What a Google key at `index` is for: "ai" (secret: it spends money), "public" (a Firebase web or Maps key, meant
 * to be in the app) or "unknown". Only what is close by counts, so a bundle that holds both is judged key by key.
 */
function googleKeyUse(text: string, index: number): 'ai' | 'public' | 'unknown' {
  const near = text.slice(Math.max(0, index - 300), index + 300);
  const line = lineTextAt(text, index).slice(0, 600);
  if (GEMINI_CODE.test(line)) return 'ai';
  if (FIREBASE_CONFIG.test(near) || BROWSER_GOOGLE.test(line)) return 'public';
  return GEMINI_CODE.test(near) ? 'ai' : 'unknown';
}

/** A Google key that may be a server key for another Google API. */
const OTHER_GOOGLE_KEY: KeyPattern = {
  id: 'google-api-key',
  name: 'Google API key',
  re: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g,
  severity: 'critical',
  envName: 'GOOGLE_API_KEY',
  rotate: 'Google Cloud → APIs & Services → Credentials',
};

/** Not in KEY_PATTERNS: a Lemon Squeezy key is a JWT, so only its context tells it apart. */
const LEMON_SQUEEZY_KEY: KeyPattern = {
  id: 'lemonsqueezy-api-key',
  name: 'Lemon Squeezy API key',
  re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  severity: 'critical',
  envName: 'LEMONSQUEEZY_API_KEY',
  rotate: 'Lemon Squeezy → Settings → API',
};

export interface KeyMatch {
  pattern: KeyPattern;
  value: string;
}

/** Every real-looking API key in a piece of text (placeholders like "sk_live_xxxx" are skipped). */
/**
 * SHA-256 of keys that are published in a provider's own documentation, so they are public by design and unlock
 * nothing of yours (Stripe's sample test keys). Kept as hashes so the keys themselves are not in this repository.
 */
const PUBLISHED_SAMPLE_KEYS = new Set([
  'f2d6ca16515033e5dce14eba840b979d27b5cbae24bb3e5bf484339667f86397',
  '2cafc0970149a84f3b9e62eaf169f36f59907a3b3e31f7b82e68c69cd27f7326',
]);

/** Is this a key published in the provider's documentation (a sample, not anyone's real key)? */
export function isPublishedSampleKey(value: string): boolean {
  return PUBLISHED_SAMPLE_KEYS.has(createHash('sha256').update(value).digest('hex'));
}

export function matchKeys(text: string): KeyMatch[] {
  const out: KeyMatch[] = [];
  for (const p of KEY_PATTERNS) {
    const re = new RegExp(p.re.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const value = m[0];
      if (p.id !== 'private-key' && looksLikePlaceholder(value)) continue;
      if (p.mustLookRandom && !looksRandom(value, p.mustLookRandom)) continue;
      if (isPublishedSampleKey(value)) continue;
      // Without the rest of the file, only a key that is clearly for AI counts.
      if (p.id === 'google-api-key' && googleKeyUse(text, m.index) !== 'ai') continue;
      out.push({ pattern: p, value });
    }
  }
  return out;
}

export type { KeyPattern };

/**
 * How the short terminal report names a leaked key: what someone can do with it, then where it is.
 * url: the provider's page for revoking keys (the menu path in `rotate` is used when there is none).
 */
const KEY_DISPLAY: Record<string, { title: string; url?: string }> = {
  'stripe-live-key': {
    title: 'Anyone can use your Stripe account: the live secret key is in your code',
    url: 'https://dashboard.stripe.com/apikeys',
  },
  'stripe-test-key': {
    title: 'Anyone can use your Stripe test account: the test secret key is in your code',
    url: 'https://dashboard.stripe.com/test/apikeys',
  },
  'anthropic-key': {
    title: 'Anyone can run up your Anthropic bill: the API key is in your code',
    url: 'https://console.anthropic.com/settings/keys',
  },
  'openrouter-key': {
    title: 'Anyone can run up your OpenRouter bill: the API key is in your code',
    url: 'https://openrouter.ai/settings/keys',
  },
  'openai-key': {
    title: 'Anyone can run up your OpenAI bill: the API key is in your code',
    url: 'https://platform.openai.com/api-keys',
  },
  'supabase-secret-key': {
    title: 'Anyone can read and delete all your Supabase data: the secret key is in your code',
    url: 'https://supabase.com/dashboard/project/_/settings/api-keys',
  },
  'stripe-webhook-secret': {
    title: 'Anyone can fake Stripe payment events: the webhook secret is in your code',
    url: 'https://dashboard.stripe.com/webhooks',
  },
  'groq-key': {
    title: 'Anyone can run up your Groq bill: the API key is in your code',
    url: 'https://console.groq.com/keys',
  },
  'huggingface-token': {
    title: 'Anyone can use your Hugging Face account: the token is in your code',
    url: 'https://huggingface.co/settings/tokens',
  },
  'aws-key': {
    title: 'Anyone can use your AWS account: the access key is in your code',
    url: 'https://console.aws.amazon.com/iam/home#/security_credentials',
  },
  'github-token': {
    title: 'Anyone can use your GitHub account: the token is in your code',
    url: 'https://github.com/settings/tokens',
  },
  'slack-token': {
    title: 'Anyone can post as your Slack app: the token is in your code',
    url: 'https://api.slack.com/apps',
  },
  'sendgrid-key': {
    title: 'Anyone can send email as you: the SendGrid API key is in your code',
    url: 'https://app.sendgrid.com/settings/api_keys',
  },
  'resend-key': {
    title: 'Anyone can send email as you: the Resend API key is in your code',
    url: 'https://resend.com/api-keys',
  },
  'private-key': { title: 'Anyone can use your private key: it is in your code' },
  'paddle-live-key': { title: 'Anyone can use your Paddle account: the live API key is in your code' },
  'paddle-sandbox-key': { title: 'Anyone can use your Paddle sandbox: the API key is in your code' },
  'convex-deploy-key': {
    title: 'Anyone can deploy to your Convex backend: the deploy key is in your code',
    url: 'https://dashboard.convex.dev',
  },
  'appwrite-api-key': { title: 'Anyone can read and change your Appwrite data: the API key is in your code' },
  'clerk-secret-key': {
    title: 'Anyone can manage your users: the Clerk secret key is in your code',
    url: 'https://dashboard.clerk.com/last-active?path=api-keys',
  },
  'clerk-test-secret-key': {
    title: 'Anyone can manage your Clerk test users: the development secret key is in your code',
    url: 'https://dashboard.clerk.com/last-active?path=api-keys',
  },
  'google-api-key': {
    title: 'Anyone can run up your Google bill: the API key is in your code',
    url: 'https://aistudio.google.com/app/apikey',
  },
  'lemonsqueezy-api-key': {
    title: 'Anyone can use your Lemon Squeezy store: the API key is in your code',
    url: 'https://app.lemonsqueezy.com/settings/api',
  },
};

/**
 * Where to see what a key was used for (request, usage or activity logs), to check whether someone else used it
 * before it was rotated. Only pages we are sure of; other providers get a general pointer instead.
 */
const KEY_USAGE: Record<string, string> = {
  'stripe-live-key': 'https://dashboard.stripe.com/logs',
  'stripe-test-key': 'https://dashboard.stripe.com/test/logs',
  'openai-key': 'https://platform.openai.com/usage',
  'openrouter-key': 'https://openrouter.ai/activity',
  'supabase-secret-key': 'https://supabase.com/dashboard/project/_/logs/explorer',
  'supabase-service-role-key': 'https://supabase.com/dashboard/project/_/logs/explorer',
  'aws-key': 'https://console.aws.amazon.com/cloudtrail/home',
  'github-token': 'https://github.com/settings/security-log',
  'sendgrid-key': 'https://app.sendgrid.com/email_activity',
  'resend-key': 'https://resend.com/emails',
};

/** The provider table, for tests: display entries and usage links by finding id. */
export const KEY_PROVIDERS = { display: KEY_DISPLAY, usage: KEY_USAGE };

/** Every key kind the secret checks can report, for tests. */
export function allKeyPatterns(): KeyPattern[] {
  return [...KEY_PATTERNS, ...Object.values(CLERK_KEYS), LEMON_SQUEEZY_KEY];
}

/** Where to revoke a leaked key of this kind: the provider's key page, or the menu path to it. */
export function rotateHint(p: KeyPattern): string {
  return KEY_DISPLAY[p.id]?.url ?? p.rotate;
}

/** The provider's usage or activity log for this kind of key, when we know it. */
export function usageLink(id: string): string | undefined {
  return KEY_USAGE[id];
}

/**
 * What to do after rotating a leaked key, added to the end of its fix prompt: check the usage log for someone else's
 * activity, look for other keys in old commits (--history) and check the live site (scan <url>). The pointer that
 * the finding itself came from (history, or a live scan) is left out.
 */
export function leakPlaybook(opts: { usage?: string; from?: 'history' | 'live' }): string {
  const steps = [
    opts.usage
      ? `check ${opts.usage} for activity I don't recognise from before the key was rotated`
      : "check the provider's usage or activity log for activity I don't recognise from before the key was rotated",
    ...(opts.from === 'history' ? [] : ['run `npx launch-doctor --history` to find keys still in old git commits']),
    ...(opts.from === 'live'
      ? []
      : [
          "after deploying, run `npx launch-doctor scan https://my-site.com` to check the live site doesn't still serve the key",
        ]),
  ];
  return `\nAfter that, remind me to:\n${steps.map((s) => `- ${s}`).join('\n')}`;
}

/** Display for a leaked key of this kind (title, where to rotate it and where to check its use). */
export function keyDisplay(p: KeyPattern, reason?: string): FindingDisplay {
  const usage = usageLink(p.id);
  return {
    title: KEY_DISPLAY[p.id]?.title ?? `Anyone can use your ${p.name}: it is in your code`,
    ...(reason ? { reason } : {}),
    rotate: rotateHint(p),
    ...(usage ? { usage } : {}),
  };
}

/**
 * A secret in a public variable (an OpenAI key behind a VITE_ prefix, say): what it unlocks, and where to rotate
 * it, guessed from the variable's name.
 * The first match wins, so the more specific names come first.
 */
const PUBLIC_VAR_PROVIDERS: [RegExp, string, string?, string?][] = [
  [
    /SERVICE_ROLE/,
    'read and delete every row in your database',
    'https://supabase.com/dashboard/project/_/settings/api-keys',
    'https://supabase.com/dashboard/project/_/logs/explorer',
  ],
  [/DATABASE_URL|DB_URL|POSTGRES_URL|MONGODB_URI|MONGO_URI|PASSWORD|PASSWD/, 'log into your database'],
  [/OPENAI/, 'run up your OpenAI bill', 'https://platform.openai.com/api-keys', 'https://platform.openai.com/usage'],
  [/ANTHROPIC|CLAUDE/, 'run up your Anthropic bill', 'https://console.anthropic.com/settings/keys'],
  [/GEMINI/, 'run up your Google AI bill', 'https://aistudio.google.com/app/apikey'],
  [/GROQ/, 'run up your Groq bill', 'https://console.groq.com/keys'],
  [
    /OPENROUTER/,
    'run up your OpenRouter bill',
    'https://openrouter.ai/settings/keys',
    'https://openrouter.ai/activity',
  ],
  [/MISTRAL/, 'run up your Mistral bill'],
  [/DEEPSEEK/, 'run up your DeepSeek bill'],
  [/PERPLEXITY/, 'run up your Perplexity bill'],
  [/REPLICATE/, 'run up your Replicate bill'],
  [/HUGGING|HF_TOKEN/, 'use your Hugging Face account', 'https://huggingface.co/settings/tokens'],
  [/COHERE/, 'run up your Cohere bill'],
  [/TOGETHER/, 'run up your Together AI bill'],
  [/ELEVENLABS/, 'run up your ElevenLabs bill'],
  [/RESEND/, 'send email as you', 'https://resend.com/api-keys', 'https://resend.com/emails'],
  [
    /SENDGRID/,
    'send email as you',
    'https://app.sendgrid.com/settings/api_keys',
    'https://app.sendgrid.com/email_activity',
  ],
  [/MAILGUN|POSTMARK/, 'send email as you'],
  [/TWILIO/, 'send texts on your bill'],
  [/STRIPE/, 'use your Stripe account', 'https://dashboard.stripe.com/apikeys', 'https://dashboard.stripe.com/logs'],
  [/LEMON_?SQUEEZY/, 'use your Lemon Squeezy store', 'https://app.lemonsqueezy.com/settings/api'],
  [/PADDLE/, 'use your Paddle account'],
  [/CONVEX_DEPLOY/, 'deploy to your Convex backend', 'https://dashboard.convex.dev'],
  [/APPWRITE/, 'read and change your Appwrite data'],
];

function publicVariableDisplay(name: string, mobile: boolean): FindingDisplay {
  const hit = PUBLIC_VAR_PROVIDERS.find(([re]) => re.test(name));
  const where = mobile ? 'your app' : 'your website';
  return {
    title: hit
      ? `Anyone can ${hit[1]}: the key is public in ${where}`
      : `Anyone can read a secret: it is public in ${where}`,
    reason: mobile ? `${name} is built into your app` : `${name} is copied into your site's JavaScript`,
    rotate: hit?.[2] ?? "in that provider's dashboard",
    ...(hit?.[3] ? { usage: hit[3] } : {}),
  };
}

/**
 * For a secret-looking public variable that code reads but that has no real value in the project: it is not shown
 * as leaked (no rotate link), because nothing proves it was ever set. It will be public as soon as it is.
 */
function publicVariableRiskDisplay(name: string, mobile: boolean): FindingDisplay {
  const hit = PUBLIC_VAR_PROVIDERS.find(([re]) => re.test(name));
  const where = mobile ? 'your app' : 'your website';
  return {
    title: hit
      ? `Anyone could ${hit[1]} once the key is set: it would be public in ${where}`
      : `A secret would be public in ${where} once it is set`,
    reason: mobile ? `${name} is read in your app's code` : `${name} is read in code that goes to the browser`,
  };
}

/** Where a secret-looking public variable shows up, for deciding what can be said about it. */
interface PublicUse {
  /** An env file that is not a template sets it to a real-looking value (or to a service_role key). */
  set?: Location;
  /** Code reads it, so it is built into the browser code (or the app) as soon as it has a value. */
  code?: Location;
  /** It only appears in a template (.env.example) or with an empty or placeholder value. */
  template?: Location;
}

/** The value given to `name` on this env file line, without quotes or a trailing comment; null if it isn't set there. */
function envLineValue(line: string, name: string): string | null {
  const kv = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(line);
  if (!kv || kv[1] !== name) return null;
  const comment = kv[2]!.search(/\s#/);
  return (comment < 0 ? kv[2]! : kv[2]!.slice(0, comment)).trim();
}

const DB_URL_RE =
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/([^:\s'"`/@]+):([^@\s'"`]+)@([^\s'"`/:?,]+)/g;
const LOCAL_HOST_RE =
  /^(localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal|db|database|postgres|mysql|mongo|mongodb|redis)$/i;
const WEAK_PLACEHOLDER_PW = /^(password|pass|postgres|root|secret|admin|pwd|user|mysql|test)$/i;

const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;

const PUBLIC_VAR_RE = /\b(NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_|PUBLIC_)([A-Z0-9_]+)/g;
const SENSITIVE_PART =
  /(SECRET|SERVICE_ROLE|PRIVATE|PASSWORD|PASSWD|OPENAI|ANTHROPIC|CLAUDE|GEMINI|GROQ|MISTRAL|DEEPSEEK|OPENROUTER|PERPLEXITY|REPLICATE|HUGGING|HF_TOKEN|COHERE|TOGETHER|ELEVENLABS|RESEND|SENDGRID|MAILGUN|POSTMARK|TWILIO_AUTH|AUTH_TOKEN|ACCESS_TOKEN|ADMIN_KEY|LEMONSQUEEZY|LEMON_SQUEEZY|PADDLE_API|CONVEX_DEPLOY|APPWRITE_API|APPWRITE_KEY)/;
const DB_PART = /(DATABASE_URL|DB_URL|POSTGRES_URL|MONGODB_URI|MONGO_URI)/;
// Settings that only mention a sensitive word, like VITE_PASSWORD_MIN_LENGTH.
const SAFE_SUFFIX =
  /(_URL|_URI|_ENDPOINT|_MODEL|_BASE|_HOST|_REGION|_VERSION|_ENABLED|_ID|_NAME|_LENGTH|_MIN|_MAX|_LIMIT|_COUNT|_TIMEOUT|_MODE|_LABEL|_TITLE|_TEXT|_PATH|_LINK)$/;

// A name that says it is a switch or a rule (NEXT_PUBLIC_DISABLE_EMAIL_PASSWORD_SIGNUP, ..._PASSWORD_REGEX_PATTERN)
// is a setting, not a secret, unless it still ends in a word that looks like one.
const SETTING_WORD =
  /(?:^|_)(?:DISABLE|DISABLED|ENABLE|ENABLED|REQUIRE|REQUIRED|ALLOW|ALLOWED|SHOW|HIDE|PATTERN|REGEX|REGEXP|POLICY|STRENGTH|COMPLEXITY)(?:_|$)/;
const SECRET_ENDING = /(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS?)$/;
/** What follows the name in an env file (=true, =1) or in code (=== 'true'): a switch, not a secret. */
const FLAG_USE =
  /^\s*(?:=\s*['"]?(?:true|false|yes|no|on|off|\d+)['"]?\s*(?:#.*)?(?:\r?\n|$)|(?:===|!==|==|!=)\s*['"]?(?:true|false|1|0)['"]?)/i;

export function isSensitivePublicName(rest: string): boolean {
  if (DB_PART.test(rest)) return true;
  if (SAFE_SUFFIX.test(rest)) return false;
  if (SETTING_WORD.test(rest) && !SECRET_ENDING.test(rest)) return false;
  return SENSITIVE_PART.test(rest);
}

const SECRETISH_NAME =
  /SECRET|TOKEN|PASSWORD|PASSWD|PWD|PRIVATE|CREDENTIAL|API_?KEY|ACCESS_?KEY|AUTH_?KEY|SIGNING|SALT|DSN|DATABASE_URL|DB_URL|CONNECTION_STRING|(?:^|_)KEY$/i;
const PLACEHOLDER_VALUE =
  /^(?:changeme|changethis|change_me|change-me|secret|password|passw0rd|test|testing|dev|development|local|none|null|undefined|todo|tbd|xxx+|\*+|\.{2,})$/i;

/**
 * Does this value (of a variable whose name sounds secret) look like a real secret? Empty values,
 * placeholders ("changethis", "your_key_here", "test_secret", "discord-client-secret"), switches and numbers,
 * publishable keys, the public Supabase demo keys and database URLs for a local machine do not.
 */
export function envValueLooksReal(raw: string): boolean {
  const v = raw.trim().replace(/^['"]|['"]$/g, '');
  if (v.length < 8) return false;
  // A database URL is judged by its password and host (its other parts, like a host called "example.net", prove nothing).
  const db = new RegExp(DB_URL_RE.source).exec(v);
  if (db) {
    const password = db[2]!;
    return !(LOCAL_HOST_RE.test(db[3]!) || WEAK_PLACEHOLDER_PW.test(password) || looksLikePlaceholder(password));
  }
  if (looksLikePlaceholder(v) || PLACEHOLDER_VALUE.test(v)) return false;
  if (/^(?:true|false|yes|no|on|off|null|\d+)$/i.test(v)) return false;
  if (/^(?:test|demo|fake|dummy|mock|sample)[-_]/i.test(v)) return false;
  // Only lower-case words joined by - or _ describes the value ("alpha-vantage-api-key"); a secret has digits or mixed case.
  if (/^[a-z]+(?:[-_ /][a-z]+)+$/.test(v)) return false;
  if (/^pk_(?:test|live)_/.test(v)) return false;
  const jwt = decodeJwtPayload(v);
  if (jwt && (jwt.iss === 'supabase-demo' || jwt.role === 'anon')) return false;
  return true;
}

/** Does an env file hold anything that looks like a real secret (a provider key, or a secret-sounding variable with a real-looking value)? */
export function holdsRealSecret(content: string): boolean {
  if (matchKeys(content).length > 0) return true;
  for (const line of content.split(/\r?\n/)) {
    const kv = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(line);
    if (!kv || !SECRETISH_NAME.test(kv[1]!)) continue;
    // Cut a trailing "  # comment" with a linear search: /\s+#.*$/ took quadratic time on a long run of spaces.
    const comment = kv[2]!.search(/\s#/);
    const value = comment < 0 ? kv[2]! : kv[2]!.slice(0, comment);
    if (envValueLooksReal(value) && !isPublishedSampleKey(value.trim().replace(/^['"]|['"]$/g, ''))) return true;
  }
  return false;
}

/** Files to search for hard-coded secrets: everything except real .env files (secrets belong there). */
const notRealEnv = (f: SourceFile) => !isRealEnvPath(f.path);

const SAMPLE_DIR = /(^|\/)(examples?|samples?|demos?|docs?|documentation)\//i;
const DOC_FILE = /\.(mdx?|rst|adoc|txt)$/i;
const SAMPLE_WORD = /\b(dummy|example|sample|fake|mock|placeholder|test vector|not a real)\b/i;
/** Kinds whose value is a made-up secret when it sits in a test, a doc or an example. */
const SAMPLE_KINDS = new Set(['stripe-webhook-secret', 'private-key']);

/** A webhook secret that is base64 of an English sentence ("This is an example of…") is a documentation sample. */
function decodesToWords(value: string): boolean {
  const b64 = /^whsec_([A-Za-z0-9+/=]{16,})$/.exec(value)?.[1];
  if (!b64) return false;
  const text = Buffer.from(b64, 'base64').toString('utf8');
  return /^[\x20-\x7e]+$/.test(text) && /example|sample|dummy|test|fake/i.test(text);
}

/**
 * Is this made-up on purpose: in a test, a doc page or an example folder, or marked "dummy" or "example" on its own
 * line? A real-looking key in a comment elsewhere is still reported.
 */
function isSampleSecret(file: SourceFile, index: number, value: string): boolean {
  return (
    isTestPath(file.path) ||
    SAMPLE_DIR.test(file.path) ||
    DOC_FILE.test(file.path) ||
    SAMPLE_WORD.test(lineTextAt(file.content, index)) ||
    decodesToWords(value)
  );
}

// ---------- secrets written into the code ----------

/** process.env.X || "literal" (and ??), os.getenv("X", "literal"), os.environ.get("X") or "literal". */
const FALLBACK_RES = [
  /(?:process\.env|import\.meta\.env)(?:\.|\[\s{0,4}["'])([A-Za-z_]\w{0,60})(?:["']\s{0,4}\])?\s{0,8}(?:\|\||\?\?)\s{0,8}(["'`])((?:(?!\2)[^\\\n]){1,200})\2/g,
  /Deno\.env\.get\(\s{0,4}["'](\w{1,60})["']\s{0,4}\)\s{0,8}(?:\|\||\?\?)\s{0,8}(["'`])((?:(?!\2)[^\\\n]){1,200})\2/g,
  /os\.(?:getenv|environ\.get)\(\s{0,4}["'](\w{1,60})["']\s{0,4},\s{0,8}(["'])((?:(?!\2)[^\\\n]){1,200})\2/g,
  /os\.(?:getenv|environ\.get)\(\s{0,4}["'](\w{1,60})["']\s{0,4}\)\s{0,8}or\s{1,8}(["'])((?:(?!\2)[^\\\n]){1,200})\2/g,
];
/** A constant or a config key that is the secret itself. */
const LITERAL_SECRET =
  /\b(ADMIN_PASS(?:WORD)?|JWT_SECRET(?:_KEY)?|SESSION_SECRET|COOKIE_SECRET|AUTH_SECRET|NEXTAUTH_SECRET|APP_SECRET|ENCRYPTION_KEY|adminPassword|jwtSecret|sessionSecret|cookieSecret)\b["']?\s{0,8}(?::\s{0,4}string\s{0,4})?[:=](?!=)\s{0,8}(["'`])((?:(?!\2)[^\\\n]){4,200})\2/g;

const FALLBACK_NAME = /SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_?KEY|ACCESS_KEY|SIGNING|SALT|ENCRYPTION|_KEY$/i;
const NOT_SECRET_NAME =
  /^(?:NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|PUBLIC_)|ANON|PUBLISHABLE|PUBLIC_KEY|SITE_KEY/i;
/** Secrets your own app checks logins or messages against: any value written down lets others forge them. */
const OWN_SECRET =
  /JWT|SESSION|COOKIE|AUTH_SECRET|ADMIN|APP_SECRET|SECRET_KEY$|ENCRYPTION|SIGNING|SALT|WEBHOOK|PASSWORD/i;
const OTHERS_SECRET = /STRIPE_SECRET|CLIENT_SECRET|API_?SECRET|API_?KEY|AWS_|SMTP|DATABASE|DB_|POSTGRES|REDIS/i;
const NOT_CODE_THAT_SHIPS =
  /(^|\/)(?:seeds?|fixtures?|mocks?|__mocks__|e2e|examples?|docs?|scripts?)\/|(^|\/)seed\.[cm]?[jt]s$/i;

/** Text that is a name, a path or an empty marker rather than a secret. */
const notAValue = (v: string, name: string) =>
  v === name ||
  /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(v) ||
  /^(?:https?:\/\/|\/|\.\/)|\$\{|^(?:none|null|undefined|false|true)$/i.test(v) ||
  !v.trim();

/**
 * Values AI coding tools reuse for a secret: "supersecretkey", "changeme", "keyboard cat", "password123". Compared
 * after lower-casing and dropping - _ . and spaces, so "super-secret-key" and "SuperSecretKey" are one word.
 */
const WEAK_SECRET_VALUE =
  /^(?:(?:super|my|your|the|some|top|very|ultra)?secret(?:key|jwt|token|value|string|code|word|phrase|here)?\d{0,4}|(?:jwt|session|cookie|auth|app|access|refresh|token)secret(?:key|here)?\d{0,4}|(?:jwt|session|token)(?:key)?|changeme|changethis|changeit|replaceme|replacethis\w{0,8}|password\d{0,6}|passw0rd|admin(?:123|password)?|letmein|qwerty\d{0,4}|1234567\d?\d?|default|keyboardcat|shhh+|test(?:secret|key)?|dev(?:secret|key)?|demo(?:secret)?|mysecret\w{0,8}|yoursecret\w{0,12}|supersecret\w{0,12})$/;
export const isWeakSecretValue = (value: string): boolean =>
  value.length <= 40 && WEAK_SECRET_VALUE.test(value.toLowerCase().replace(/[-_.\s]/g, ''));

interface Written {
  m: Match;
  name: string;
  fallback: boolean;
  /** The value is one anyone can guess. */
  weak?: boolean;
  /** The guessable value is written straight into a signing call. */
  direct?: boolean;
}

function writtenSecrets(ctx: ProjectContext): Written[] {
  const inCode = (f: SourceFile) => isCodeFile(f) && !isTestPath(f.path) && !NOT_CODE_THAT_SHIPS.test(f.path);
  const out: Written[] = [];
  const seen = new Set<string>();
  const add = (m: Match, name: string, fallback: boolean, value = '', direct = false) => {
    const key = `${m.file.path}:${m.line}`;
    if (seen.has(key) || matchKeys(m.match[0]).length) return; // a provider key is reported as that key
    seen.add(key);
    out.push({ m, name, fallback, weak: isWeakSecretValue(value), direct });
  };
  for (const re of FALLBACK_RES) {
    for (const m of ctx.findCode(re, inCode, 200)) {
      const name = m.match[1]!;
      const value = m.match[3]!;
      if (!FALLBACK_NAME.test(name) || NOT_SECRET_NAME.test(name) || notAValue(value, name)) continue;
      if (/_(?:URL|URI|NAME|ID|PATH|LENGTH|EXPIRES?\w*|TTL|ALGORITHM|HEADER)$/i.test(name)) continue;
      // A stand-in for another service's key only makes its calls fail; a real-looking one is a leak.
      if ((OTHERS_SECRET.test(name) || !OWN_SECRET.test(name)) && !envValueLooksReal(value)) continue;
      add(m, name, true, value);
    }
  }
  for (const m of ctx.findCode(LITERAL_SECRET, inCode, 200)) {
    if (!notAValue(m.match[3]!, m.match[1]!)) add(m, m.match[1]!, false, m.match[3]!);
  }
  // The weak value handed straight to the call that signs (no constant, no variable name to look at).
  for (const file of ctx.files) {
    if (!inCode(file)) continue;
    for (const { index, value } of signingLiterals(ctx.codeOf(file))) {
      if (!isWeakSecretValue(value)) continue;
      const m: Match = { file, index, line: ctx.lineOf(file, index), match: [value] as unknown as RegExpExecArray };
      add(m, 'The secret that signs your tokens', false, value, true);
    }
  }
  return out;
}

/** Names of secrets that sign logins, tokens or sessions (database and admin passwords are a different problem). */
const SIGNING_NAME = /JWT|SESSION|COOKIE|AUTH_SECRET|APP_SECRET|SECRET_KEY|SIGNING|ENCRYPTION|TOKEN_SECRET|^SECRET$/i;

/** A Compose file for development, testing or local use: a weak secret there is normal. */
const LOCAL_COMPOSE = /(?:^|[/._-])(?:dev|development|test|testing|local|ci|e2e|demo|sandbox)(?:[/._-]|$)/i;

/** A guessable token or session secret set in a Docker Compose file: a warning, since it may only be for local use. */
function weakComposeSecrets(ctx: ProjectContext): Finding[] {
  const out: Finding[] = [];
  for (const f of ctx.files) {
    if (
      !/(^|\/)(?:docker-compose[\w.-]*|compose[\w.-]*)\.ya?ml$/i.test(f.path) ||
      isTestPath(f.path) ||
      SAMPLE_DIR.test(f.path) ||
      DOC_FILE.test(f.path) ||
      LOCAL_COMPOSE.test(f.path)
    )
      continue;
    const lines = f.content.split('\n');
    for (let i = 0; i < lines.length && out.length < 5; i++) {
      const kv =
        /^\s{0,40}(?:-\s{1,4})?([A-Z][A-Z0-9_]{1,60})\s{0,4}[:=]\s{0,4}["']?([^"'\s#$]{3,40})["']?\s{0,4}(?:#.*)?$/.exec(
          lines[i]!,
        );
      if (!kv || !SIGNING_NAME.test(kv[1]!) || NOT_SECRET_NAME.test(kv[1]!) || OTHERS_SECRET.test(kv[1]!)) continue;
      if (!isWeakSecretValue(kv[2]!) || SAMPLE_WORD.test(lines[i]!)) continue;
      const loc = { file: f.path, line: i + 1 };
      out.push({
        id: 'weak-secret-value',
        severity: 'warning',
        title: `${kv[1]} is set to a value anyone can guess`,
        why: `${kv[1]} is "${kv[2]}" in ${f.path}. If the app runs with it in production, anyone can forge logins or sessions. Docker Compose files are often committed and reused.`,
        location: loc,
        fixPrompt: `In ${where(loc)} ${kv[1]} is set to a guessable value. Please read it from an environment variable or secret instead (for example \${${kv[1]}:?set it}), generate a long random value with "openssl rand -base64 48" for each environment, and keep it out of git. If this file is only for local development, add a comment saying so.`,
      });
    }
  }
  return out;
}

function writtenSecretFinding({ m, name, fallback, weak, direct }: Written): Finding {
  const loc = at(m);
  // A guessable fallback for a signing secret: said plainly, since it only matters when the variable is unset.
  const weakFallback = fallback && weak === true && SIGNING_NAME.test(name);
  return {
    id: 'hardcoded-fallback-secret',
    severity: fallback ? 'warning' : 'critical',
    title: fallback ? `${name} falls back to a value written in your code` : `${name} is written directly in your code`,
    why: direct
      ? `${name} is a value anyone can guess ("supersecretkey", "changeme" and the like are the first things an attacker tries), and it is written straight into the call that signs your logins or sessions. Anyone can forge a token and sign in as any user, admin included.`
      : weakFallback
        ? `${name} falls back to a value anyone can guess, for a secret that signs logins or sessions. This is only exploitable if ${name} is not set in production: then anyone can forge a token and sign in as any user, admin included. If it is set, the fallback is never used. Remove the fallback, so a missing value stops the app instead.`
        : fallback
          ? `If ${name} is ever missing on the server, your app quietly uses the value in the code, which anyone who sees the code knows. They could sign in as anyone or forge requests.`
          : `Anyone who can read this code, or an old copy of it, knows ${name} and can use it to get in or forge sessions.`,
    location: loc,
    fixPrompt:
      `In ${where(loc)} ${name} ${fallback ? 'has a hard-coded fallback' : 'is hard-coded'}. Please read it only from an environment variable, and make the app stop with a clear error at start-up when it is missing. ` +
      'Add the name (with no value) to .env.example. Then remind me to set a new long random value on the server, because the old one is in the code.',
  };
}

function hardcodedFinding(ctx: ProjectContext, p: KeyPattern, m: Match): Finding {
  const client = ctx.isClient(m.file);
  const shown = p.id === 'private-key' ? '-----BEGIN … PRIVATE KEY-----' : mask(m.match[0]);
  const shipped = ctx.isMobileFile(m.file.path)
    ? `This file is built into your app, and anyone who installs it can unpack the app and copy the key (${shown}).`
    : `This file is sent to every visitor's browser, so anyone can copy the key (${shown}) and use your account.`;
  return {
    id: p.id,
    severity: client ? 'critical' : p.severity,
    title: `${capitalize(p.name)} is written directly in your code`,
    why: client
      ? shipped
      : `Anyone who can see your code (GitHub, collaborators, AI tools) can copy this key (${shown}) and use your account. Keys belong in environment variables.`,
    location: at(m),
    subjects: [p.id === 'private-key' ? `key:private-key@${m.file.path}` : `key:${shown}`],
    display: keyDisplay(
      p,
      !client
        ? 'visible to anyone who can see your code'
        : ctx.isMobileFile(m.file.path)
          ? 'built into your app'
          : "sent to every visitor's browser",
    ),
    fixPrompt:
      `In ${where(at(m))} there is a hard-coded ${p.name} (it starts with "${shown}"). Please:\n` +
      `1. Move it into an environment variable called ${p.envName} in my .env file and read it with process.env.${p.envName}, only in server-side code (never in browser/frontend code).\n` +
      `2. Make sure .env is listed in .gitignore.\n` +
      `3. Search the whole project for any other copies of this key and remove them.\n` +
      `Then tell me step by step how to revoke this key and create a new one (${p.rotate}), because it has probably already leaked.` +
      leakPlaybook({ usage: usageLink(p.id) }),
  };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const secretsCheck: Check = {
  id: 'secrets',
  name: 'Secrets & keys',
  weight: 3,
  ids: [
    'hardcoded-fallback-secret',
    'weak-secret-value',
    ...KEY_PATTERNS.map((p) => p.id),
    ...Object.values(CLERK_KEYS).map((p) => p.id),
    'lemonsqueezy-api-key',
    'database-password',
    'supabase-service-role-key',
    'public-secret-variable',
    'env-committed',
    'env-not-ignored',
    'separate-keys',
    'secret-in-history',
  ],
  run(ctx) {
    const out = emptyOutput();

    // Files that are only searched for keys. One that git ignores stays on this computer, like .env.
    const localOnly = ctx.ignoredAmong(ctx.keyOnlyFiles.filter((f) => !ctx.isTracked(f.path)).map((f) => f.path));
    const keyOnly = ctx.keyOnlyFiles.filter((f) => !localOnly.has(f.path));
    const findKeys = (re: RegExp): Match[] => {
      const matches = ctx.find(re, notRealEnv);
      for (const file of keyOnly) {
        const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
        let found: RegExpExecArray | null;
        for (let n = 0; n < 100 && (found = g.exec(file.content)); n++) {
          matches.push({ file, index: found.index, line: ctx.lineOf(file, found.index), match: found });
          if (found[0].length === 0) g.lastIndex++;
        }
      }
      return matches;
    };

    // 1. Hard-coded API keys
    const seen = new Set<string>();
    let publicGoogleKey = false;
    let hardcoded = 0;
    for (const p of KEY_PATTERNS) {
      for (const m of findKeys(p.re)) {
        if (p.id !== 'private-key' && looksLikePlaceholder(m.match[0])) continue;
        if (isPublishedSampleKey(m.match[0])) continue;
        if (SAMPLE_KINDS.has(p.id) && isSampleSecret(m.file, m.index, m.match[0])) continue;
        if (p.mustLookRandom && !looksRandom(m.match[0], p.mustLookRandom)) continue;
        let kind = keyKind(ctx, p, m);
        if (p.id === 'google-api-key') {
          let use = googleKeyUse(m.file.content, m.index);
          if (use === 'unknown' && GEMINI_CODE.test(m.file.content)) use = 'ai';
          // A Maps or Firebase key in the browser is meant to be there: no leak, but it must be restricted (see below).
          if (use === 'public' || (use === 'unknown' && ctx.isClient(m.file))) {
            publicGoogleKey = true;
            continue;
          }
          if (use === 'unknown') kind = OTHER_GOOGLE_KEY;
        }
        const key = `${kind.id}|${m.file.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (++hardcoded > 10) break;
        out.findings.push(hardcodedFinding(ctx, kind, m));
      }
    }

    // Built files under public/ are served to every visitor. They are not code anyone edits, so only keys are searched.
    for (const file of ctx.builtAssets) {
      for (const p of KEY_PATTERNS) {
        const re = new RegExp(p.re.source, 'g');
        for (let found = re.exec(file.content); found; found = re.exec(file.content)) {
          const value = found[0];
          if (p.id !== 'private-key' && looksLikePlaceholder(value)) continue;
          if (isPublishedSampleKey(value) || (p.mustLookRandom && !looksRandom(value, p.mustLookRandom))) continue;
          if (p.id === 'google-api-key' && googleKeyUse(file.content, found.index) !== 'ai') continue;
          // A test key is meant for testing, not secret enough to raise above a warning, but it is public here.
          const m: Match = { file, index: found.index, line: ctx.lineOf(file, found.index), match: found };
          const finding = hardcodedFinding(ctx, p, m);
          finding.severity = p.severity;
          finding.why = `This built file is served to every visitor, so anyone can copy the key (${mask(value)}) and use your account.`;
          out.findings.push(finding);
          hardcoded++;
          break;
        }
      }
    }

    // 2. Database connection strings with real passwords
    for (const m of findKeys(DB_URL_RE)) {
      const password = m.match[2]!;
      const host = m.match[3]!;
      if (LOCAL_HOST_RE.test(host) || WEAK_PLACEHOLDER_PW.test(password) || looksLikePlaceholder(password)) continue;
      if (password.startsWith('$') || password.startsWith('[') || password.startsWith('%')) continue;
      // A template like postgres://[user][:password]@[host], and a password written in a test, doc or example.
      if (/[[\]<>{}]/.test(m.match[1]!) || /[\]<>{}]/.test(password) || isSampleSecret(m.file, m.index, password))
        continue;
      const key = `db-url|${m.file.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hardcoded++;
      out.findings.push({
        id: 'database-password',
        severity: 'critical',
        title: 'Your database password is written directly in your code',
        why: 'Anyone who sees this file can log straight into your database and read, change or delete everything.',
        location: at(m),
        display: {
          title: 'Anyone can log into your database: the password is in your code',
          reason: 'visible to anyone who can see this file',
        },
        fixPrompt:
          `In ${where(at(m))} there is a database connection string with the password written in it. ` +
          `Move it into an environment variable called DATABASE_URL in .env (make sure .env is in .gitignore), ` +
          `read it with process.env.DATABASE_URL only on the server, and remove every hard-coded copy. ` +
          `Then tell me how to change the database password in my database provider's dashboard, since the old one may have leaked.`,
      });
    }

    // 3. Supabase service_role keys (they bypass all database security)
    for (const m of findKeys(JWT_RE)) {
      const payload = decodeJwtPayload(m.match[0]);
      // The keys `supabase start` prints for a local database are the same for everyone and are public.
      if (payload?.iss === 'supabase-demo') continue;
      if (payload?.role !== 'service_role') {
        if (!/lemon[\s_-]?squeezy/i.test(lineTextAt(m.file.content, m.index))) continue;
        const key = `lemonsqueezy|${m.file.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hardcoded++;
        out.findings.push(hardcodedFinding(ctx, LEMON_SQUEEZY_KEY, m));
        continue;
      }
      const key = `service-role|${m.file.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hardcoded++;
      out.findings.push({
        id: 'supabase-service-role-key',
        severity: 'critical',
        title: 'Supabase service_role key is written directly in your code',
        why: 'The service_role key skips all of your database security rules (RLS). Anyone who finds it can read and delete every row in every table.',
        location: at(m),
        display: {
          title: 'Anyone can read and delete every row: the Supabase service_role key is in your code',
          reason: 'this key skips Row Level Security',
          rotate: 'https://supabase.com/dashboard/project/_/settings/api-keys',
          usage: 'https://supabase.com/dashboard/project/_/logs/explorer',
        },
        fixPrompt:
          `In ${where(at(m))} my Supabase service_role key is hard-coded. Please remove it from the code. ` +
          `Frontend code must only use the anon (public) key. If some feature truly needs admin access, move that code into a server-only place ` +
          `(an API route or a Supabase Edge Function) that reads SUPABASE_SERVICE_ROLE_KEY from environment variables. ` +
          `Then tell me how to rotate the service_role key / JWT secret in the Supabase dashboard.` +
          leakPlaybook({ usage: usageLink('supabase-service-role-key') }),
      });
    }

    const written = writtenSecrets(ctx);
    for (const w of written.slice(0, 5)) out.findings.push(writtenSecretFinding(w));
    out.findings.push(...weakComposeSecrets(ctx));
    noteCut(
      out,
      'hardcoded-fallback-secret',
      5,
      written.map((w) => `${w.name} (${where(at(w.m))})`),
    );

    if (hardcoded === 0 && !written.length && !out.findings.some((f) => f.id === 'weak-secret-value')) {
      out.passed.push(
        'No known API key formats, database URL passwords or written-in secret values found in your code',
      );
    }

    // 4. Secrets exposed through "public" env variable names
    // Each name is sorted by what the project proves: a real value in an env file (it has leaked into every build
    // that reads it), code that reads it (it will be public as soon as it is set), or only a template or an empty or
    // placeholder value (nothing has leaked; the name is a bad habit). Only the first is reported as leaked.
    const publicHits = new Map<string, PublicUse>();
    const publicUse = (name: string): PublicUse => {
      let u = publicHits.get(name);
      if (!u) publicHits.set(name, (u = {}));
      return u;
    };
    // Big apps reference public variables thousands of times, so don't stop early.
    // A name that only appears in a comment ("// never use VITE_..._KEY") exposes nothing, so comments are left
    // out: findCode() blanks them in code files, and commented-out lines are skipped in .env files.
    // Real key values are still found in comments, by the hard-coded key search above, which reads raw text.
    for (const m of ctx.findCode(PUBLIC_VAR_RE, (f) => isCodeFile(f) || isEnvPath(f.path), 200_000)) {
      const inEnv = isEnvPath(m.file.path);
      const lineText = lineTextAt(m.file.content, m.index);
      if (inEnv && /^\s*#/.test(lineText)) continue;
      const full = m.match[0];
      if (!isSensitivePublicName(m.match[2]!)) continue;
      // A variable that is set to, or compared with, true / false / a number is a switch, not a secret.
      if (FLAG_USE.test(m.file.content.slice(m.index + full.length, m.index + full.length + 60))) continue;
      const u = publicUse(full);
      if (!inEnv) {
        u.code ??= at(m);
        continue;
      }
      // A real-looking value counts as set even in a template: .env.example is committed, so that value is public
      // in the repository. Only empty and placeholder values are left as a naming problem.
      const value = envLineValue(lineText, full);
      if (value !== null && envValueLooksReal(value) && !looksLikePlaceholder(value)) u.set ??= at(m);
      else u.template ??= at(m);
    }
    // A public variable that actually holds a service_role key
    for (const file of ctx.files.filter((f) => isEnvPath(f.path))) {
      file.content.split(/\r?\n/).forEach((line, i) => {
        const kv =
          /^\s*(?:export\s+)?((?:NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|PUBLIC_)[A-Z0-9_]+)\s*=\s*['"]?([^'"\s#]+)/.exec(
            line,
          );
        const payload = kv ? decodeJwtPayload(kv[2]!) : null;
        if (kv && payload?.role === 'service_role' && payload.iss !== 'supabase-demo' && !publicHits.get(kv[1]!)?.set) {
          publicUse(kv[1]!).set = { file: file.path, line: i + 1 };
        }
      });
    }
    let publicCount = 0;
    for (const [name, use] of publicHits) {
      if (++publicCount > 5) break;
      const prefix = /^(NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_|PUBLIC_)/.exec(name)?.[1] ?? '';
      const mobile = prefix === 'EXPO_PUBLIC_';
      const bundle = mobile ? 'your app' : "your website's JavaScript";
      if (!use.set && use.code) {
        // Code reads it, but no file gives it a real value: it is public as soon as it is set, and this scan can't
        // see your host's settings. Still critical (the next deploy with a value leaks it), but no "already leaked".
        const loc = use.code;
        out.findings.push({
          id: 'public-secret-variable',
          severity: 'critical',
          title: `Secret-looking public variable ${name} is read in ${mobile ? "your app's" : 'browser'} code`,
          why:
            `${name} looks like a secret and your code reads it. ` +
            (mobile
              ? 'Anything starting with EXPO_PUBLIC_ is built into your app, '
              : `Anything starting with ${prefix} is copied into ${bundle} when it is built, `) +
            `so as soon as it has a value (in .env or your host's settings) everyone can read it. No real value was found in your project files, ` +
            `so this scan can't tell whether it has been set yet. That prefix is only for values that are safe to be public.`,
          location: loc,
          subjects: [`env:${name}`],
          display: publicVariableRiskDisplay(name, mobile),
          fixPrompt:
            `My app reads an environment variable called ${name} (see ${where(loc)}). Because it starts with ${prefix}, its value is bundled into the ${mobile ? 'app' : 'browser code'} as soon as it is set, and anyone can read it there. Please:\n` +
            `1. Rename it to a server-only name without the ${prefix} prefix.\n` +
            `2. Move every piece of code that uses it into server-side code (an API route, server action, or Supabase Edge Function) and make the ${mobile ? 'app' : 'frontend'} call that instead.\n` +
            `3. Update .env and .env.example.\n` +
            `Then ask me whether this variable was ever set to a real key in a build that was deployed (in .env or in my host's settings). ` +
            `If it was, tell me how to rotate the key in the provider's dashboard, because it was public. If it never was, nothing has leaked and no rotation is needed.`,
        });
        continue;
      }
      if (!use.set) {
        // Only in a template, or set to nothing or a placeholder, and no code reads it: nothing ships, nothing leaked.
        const loc = use.template!;
        out.findings.push({
          id: 'public-secret-variable',
          severity: 'warning',
          title: `${loc.file} gives a secret the public prefix ${prefix}: ${name}`,
          why:
            `${loc.file} suggests keeping a secret in ${name}. Nothing in your code reads it and it has no real value, so nothing has leaked, ` +
            `but anything starting with ${prefix} is copied into ${bundle} once code reads it. That prefix is only for values that are safe to be public.`,
          location: loc,
          subjects: [`env:${name}`],
          display: {
            title: `A template gives a secret a public name: ${name}`,
            reason: `${prefix} values are copied into ${mobile ? 'your app' : 'your website'} once code reads them`,
          },
          fixPrompt:
            `My ${loc.file} has a variable called ${name}. It looks like a secret but starts with ${prefix}, which would put it in the ${mobile ? 'app' : 'browser code'} as soon as any code reads it. ` +
            `Nothing reads it today and it has no real value, so nothing has leaked. Please rename it to a server-only name without the ${prefix} prefix in every .env file and template and in any docs that mention it. ` +
            `If a feature is meant to use it, put that code on the server (an API route, server action, or Supabase Edge Function).`,
        });
        continue;
      }
      const loc = use.set;
      out.findings.push({
        id: 'public-secret-variable',
        severity: 'critical',
        title: `Secret exposed through the public variable ${name}`,
        why:
          prefix === 'EXPO_PUBLIC_'
            ? 'Anything starting with EXPO_PUBLIC_ is built into your app, so anyone who installs it can read it. That prefix is only for values that are safe to be public.'
            : `Anything starting with ${prefix} gets copied into your website's JavaScript, so every visitor can read it. That prefix is only for values that are safe to be public.`,
        location: loc,
        subjects: [`env:${name}`],
        display: publicVariableDisplay(name, prefix === 'EXPO_PUBLIC_'),
        fixPrompt:
          `My app has an environment variable called ${name} (see ${where(loc)}). Because it starts with ${prefix}, it is bundled into the browser code and anyone can read it. Please:\n` +
          `1. Rename it to a server-only name without the ${prefix} prefix.\n` +
          `2. Move every piece of code that uses it into server-side code (an API route, server action, or Supabase Edge Function) and make the frontend call that instead.\n` +
          `3. Update .env and .env.example.\n` +
          `Then tell me how to rotate this key in the provider's dashboard, because it has already been public.` +
          leakPlaybook({ usage: publicVariableDisplay(name, prefix === 'EXPO_PUBLIC_').usage }),
      });
    }
    if (publicHits.size === 0) {
      out.passed.push('No secret keys in public (NEXT_PUBLIC_ / VITE_) variables');
    }

    // 5. .env files kept out of git
    const realEnvs = ctx.files.filter(
      (f) => isRealEnvPath(f.path) && /^[ \t]*(?:export[ \t]+)?[A-Za-z_]\w*[ \t]*=[ \t]*['"]?[^\s'"#]/m.test(f.content),
    );
    if (realEnvs.length) {
      const committed = realEnvs.filter((f) => ctx.isTracked(f.path));
      const notCommitted = realEnvs.filter((f) => !ctx.isTracked(f.path));
      const ignored = ctx.ignoredAmong(notCommitted.map((f) => f.path));
      const exposed = notCommitted.filter((f) => !ignored.has(f.path));

      for (const f of committed.slice(0, 3)) {
        // Critical only when the file holds something that looks like a real secret. Many starters commit a
        // .env with placeholders and public settings on purpose; that is a habit to fix, but nothing has leaked.
        const real = holdsRealSecret(f.content);
        out.findings.push({
          id: 'env-committed',
          severity: real ? 'critical' : 'warning',
          title: `${f.path} is saved in git`,
          why: real
            ? 'Your .env file holds your secret keys and it has been committed to git. If this repo is ever pushed to GitHub (even privately), those keys are exposed — and they stay in the git history even after you delete the file.'
            : "This .env file is saved in git. It only holds placeholders and public settings right now, so nothing has leaked, but the first real key you add to it will be uploaded with your code (and stays in git history). Keep real keys in an untracked file or in your host's settings.",
          location: { file: f.path },
          ...(real
            ? {
                display: {
                  title: `Your secret keys are in git: ${f.path} is committed`,
                  reason: 'they stay in git history, so rotate every key in it',
                },
              }
            : {}),
          fixPrompt: real
            ? `My ${f.path} file (with secret keys) is tracked by git. Please: add it to .gitignore, run "git rm --cached ${f.path}" so git stops tracking it (the file stays on my computer), ` +
              `and create a .env.example with the same variable names but no values. Then list every key inside it and tell me how to rotate each one, because they are in my git history.` +
              leakPlaybook({})
            : `My ${f.path} file is tracked by git. It only has placeholders and public settings today, but real keys will end up in it. Please rename it to ${f.path.replace(/\.env(?=[^/]*$)/, '.env.example')} (keep it in git as the template) ` +
              `and add ${f.path} to .gitignore, so each developer's real values stay on their own machine.`,
        });
      }
      noteCut(
        out,
        'env-committed',
        3,
        committed.map((f) => f.path),
      );
      for (const f of exposed.slice(0, 3)) {
        const real = holdsRealSecret(f.content);
        out.findings.push({
          id: 'env-not-ignored',
          severity: ctx.gitRoot && real ? 'critical' : 'warning',
          title: `${f.path} is not in .gitignore`,
          why: !real
            ? 'This .env file only holds placeholders and public settings right now, but it is not in .gitignore, so the first real key you add will be uploaded with your code.'
            : ctx.gitRoot
              ? 'The next "git add ." will upload your secret keys along with your code.'
              : 'As soon as you put this project on GitHub, your secret keys will be uploaded with it.',
          location: { file: f.path },
          ...(ctx.gitRoot && real
            ? {
                display: {
                  title: `Your secret keys will be uploaded with your code: ${f.path} is not in .gitignore`,
                  reason: 'the next "git add ." includes it',
                },
              }
            : {}),
          fixPrompt:
            `Add ${f.path} (and other .env files except .env.example) to my .gitignore so my secret keys are never committed. ` +
            `Use a pattern like ".env*" followed by "!.env.example". Then create .env.example with the same variable names but empty values.`,
        });
      }
      noteCut(
        out,
        'env-not-ignored',
        3,
        exposed.map((f) => f.path),
      );
      if (!committed.length && !exposed.length) out.passed.push('.env files are kept out of git');
    }

    if (publicGoogleKey) {
      out.manual.push({
        id: 'restrict-google-key',
        title: 'Restrict your Google Maps / Firebase key to your own domain',
        how: 'This key is public by design, but unrestricted anyone can use it on their own site at your cost. In Google Cloud → APIs & Services → Credentials, set "Websites" (HTTP referrers) to your domain and limit it to the APIs you use.',
      });
    }

    out.manual.push({
      id: 'separate-keys',
      title: 'Use separate keys for testing and for the live app',
      how: 'Use test-mode keys on your laptop and live keys only in your hosting dashboard (Vercel, Netlify, Render…). If you ever pasted a key into a chat, screenshot or public repo, rotate it.',
    });

    return out;
  },
};
