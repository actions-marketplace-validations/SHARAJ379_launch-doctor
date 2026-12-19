/**
 * What kind of work each finding id is, and how findings of one rule group into tasks: the data behind the MCP tool
 * fix_plan (src/fix-plan.ts). Plain data keyed by rule id, like src/explanations.ts; test/fix-plan.test.ts fails when an
 * id in CHECKS[].ids has no entry, so a new rule cannot ship without one.
 *
 * - kind: "code change" is something an AI coding tool can do in the project; "needs a human" is a dashboard
 *   setting, a key rotation, a decision or a text only the owner can write.
 * - effort: a band, never minutes.
 * - scope: what findings of this rule have in common when they share a task. "subjects": the same entry in
 *   Finding.subjects (the same key in several files, the same table). "file": the same rule in the same file.
 *   "provider": the same payment provider. "project": every finding of the rule.
 * - rotate: a leaked secret. "first": the key must be rotated by a person before it is removed from the code (two
 *   tasks, the second after the first). "optional": a test key, no rotation task. "only": the key is not in the code
 *   any more (git history), so rotation is all there is.
 */

export type TaskKind = 'code change' | 'needs a human';
export type Effort = 'about 5 min' | 'about 30 min' | 'needs a decision';
export type Scope = 'subjects' | 'file' | 'project' | 'provider';

export interface FixRule {
  family: string;
  kind: TaskKind;
  effort: Effort;
  scope: Scope;
  provider?: string;
  rotate?: 'first' | 'optional' | 'only';
}

const code = (family: string, effort: Effort, scope: Scope, provider?: string): FixRule => ({
  family,
  kind: 'code change',
  effort,
  scope,
  ...(provider ? { provider } : {}),
});
const human = (family: string, effort: Effort, scope: Scope = 'project'): FixRule => ({
  family,
  kind: 'needs a human',
  effort,
  scope,
});
const key = (
  rotate: FixRule['rotate'] = 'first',
  effort: Effort = 'about 5 min',
  scope: Scope = 'subjects',
): FixRule => ({
  family: 'leaked-key',
  kind: 'code change',
  effort,
  scope,
  rotate,
});

/** A finding id that has no entry (a rule from a newer version): its own task, for a person to decide. */
export const UNKNOWN_RULE: FixRule = {
  family: 'other',
  kind: 'code change',
  effort: 'needs a decision',
  scope: 'file',
};

export const FIX_RULES: Record<string, FixRule> = {
  // ---------- secrets ----------
  'stripe-live-key': key(),
  'stripe-test-key': key('optional'),
  'anthropic-key': key(),
  'openrouter-key': key(),
  'openai-key': key(),
  'supabase-secret-key': key(),
  'stripe-webhook-secret': key(),
  'groq-key': key(),
  'huggingface-token': key(),
  'aws-key': key(),
  'github-token': key(),
  'slack-token': key(),
  'sendgrid-key': key(),
  'resend-key': key(),
  'private-key': key(),
  'paddle-live-key': key(),
  'paddle-sandbox-key': key('optional'),
  'convex-deploy-key': key(),
  'appwrite-api-key': key(),
  'clerk-secret-key': key(),
  'clerk-test-secret-key': key('optional'),
  'google-api-key': key(),
  'lemonsqueezy-api-key': key(),
  'database-password': key('first', 'about 30 min', 'project'),
  'hardcoded-fallback-secret': code('server-auth', 'about 30 min', 'file'),
  'weak-secret-value': code('server-auth', 'about 30 min', 'file'),
  'supabase-service-role-key': key('first', 'about 30 min', 'project'),
  'public-secret-variable': key('first', 'about 30 min'),
  'env-committed': key('first', 'about 30 min', 'project'),
  'env-not-ignored': code('hygiene', 'about 5 min', 'project'),
  'separate-keys': code('hygiene', 'needs a decision', 'project'),
  'secret-in-history': {
    family: 'leaked-key',
    kind: 'needs a human',
    effort: 'about 5 min',
    scope: 'project',
    rotate: 'only',
  },

  // ---------- database ----------
  'supabase-rls-missing': code('rls', 'about 30 min', 'subjects'),
  'supabase-open-policy': code('rls', 'about 30 min', 'subjects'),
  'supabase-signed-in-write-policy': code('rls', 'about 30 min', 'subjects'),
  'supabase-self-escalation-policy': code('rls', 'about 30 min', 'subjects'),
  'supabase-signed-in-read-policy': code('rls', 'about 30 min', 'subjects'),
  'supabase-public-read-policy': code('rls', 'about 30 min', 'subjects'),
  'supabase-public-read': human('checklist', 'about 5 min'),
  'supabase-rls-dashboard': human('checklist', 'about 5 min'),
  'supabase-public-bucket': code('storage', 'about 30 min', 'file'),
  'supabase-storage-open-write': code('storage', 'about 30 min', 'file'),
  'supabase-storage-dashboard': human('checklist', 'about 5 min'),
  'firebase-open-rules': code('db-rules', 'about 30 min', 'file'),
  'firebase-signed-in-rules': code('db-rules', 'about 30 min', 'file'),
  'firebase-rules-console': human('checklist', 'about 5 min'),
  'convex-public-mutation': code('server-auth', 'about 30 min', 'file'),
  'appwrite-open-permission': code('db-rules', 'about 30 min', 'file'),
  'appwrite-signed-in-write': code('db-rules', 'about 30 min', 'file'),
  'appwrite-permissions-console': human('checklist', 'about 5 min'),
  'sqlite-on-serverless': code('db-config', 'needs a decision', 'project'),
  'prisma-db-push': code('db-config', 'about 5 min', 'project'),
  backups: human('checklist', 'about 30 min'),

  // ---------- access ----------
  'server-action-no-auth': code('server-auth', 'about 30 min', 'file'),
  'open-admin-endpoint': code('server-auth', 'about 30 min', 'file'),
  'open-email-relay': code('server-auth', 'about 30 min', 'file'),
  'api-list-no-auth': code('server-auth', 'about 30 min', 'file'),
  'api-write-no-auth': code('server-auth', 'about 30 min', 'file'),
  'missing-ownership-check': code('server-auth', 'about 30 min', 'file'),
  'user-metadata-role': code('server-auth', 'about 30 min', 'file'),
  'mass-assignment': code('server-auth', 'about 30 min', 'file'),
  'client-only-admin-check': code('client-gate', 'about 30 min', 'project'),
  'jwt-not-verified': code('server-auth', 'about 30 min', 'file'),
  'jwt-none-algorithm': code('server-auth', 'about 5 min', 'file'),
  'jwt-no-expiry': code('server-auth', 'about 30 min', 'file'),
  'supabase-getsession-server': code('server-auth', 'about 30 min', 'file'),
  'test-other-users-data': human('checklist', 'about 30 min'),
  'express-unresolved': human('checklist', 'about 30 min'),
  'server-actions-middleware-only': code('server-auth', 'about 30 min', 'file'),

  // ---------- payments ----------
  'stripe-webhook-unverified': code('webhook', 'about 30 min', 'provider', 'stripe'),
  'stripe-webhook-parsed-body': code('webhook', 'about 30 min', 'provider', 'stripe'),
  'stripe-no-webhook': code('webhook', 'about 30 min', 'provider', 'stripe'),
  'webhook-verify-fallback': code('webhook', 'about 30 min', 'provider', 'other'),
  'webhook-missing-signature-fallback': code('webhook', 'about 30 min', 'provider', 'other'),
  'razorpay-unverified': code('webhook', 'about 30 min', 'provider', 'razorpay'),
  'lemonsqueezy-webhook-unverified': code('webhook', 'about 30 min', 'provider', 'lemonsqueezy'),
  'lemonsqueezy-webhook-parsed-body': code('webhook', 'about 30 min', 'provider', 'lemonsqueezy'),
  'lemonsqueezy-no-webhook': code('webhook', 'about 30 min', 'provider', 'lemonsqueezy'),
  'paddle-webhook-unverified': code('webhook', 'about 30 min', 'provider', 'paddle'),
  'paddle-webhook-parsed-body': code('webhook', 'about 30 min', 'provider', 'paddle'),
  'paddle-no-webhook': code('webhook', 'about 30 min', 'provider', 'paddle'),
  'other-provider-webhooks': human('checklist', 'about 30 min'),
  'live-test-purchase': human('checklist', 'about 30 min'),

  // ---------- costs ----------
  'ai-in-browser': { family: 'ai-cost', kind: 'code change', effort: 'about 30 min', scope: 'file', rotate: 'first' },
  'ai-endpoint-no-auth': code('server-auth', 'about 30 min', 'file'),
  'no-rate-limit': code('rate-limit', 'about 30 min', 'project'),
  'spending-limits': human('checklist', 'about 5 min'),
  'twilio-geo': human('checklist', 'about 5 min'),

  // ---------- email ----------
  'email-test-sender': human('dashboard', 'about 30 min'),
  'email-personal-gmail': human('dashboard', 'needs a decision'),
  'email-domain-not-found': human('dashboard', 'about 30 min'),
  'email-no-spf': human('dashboard', 'about 5 min'),
  'email-spf-return-path': human('dashboard', 'about 5 min'),
  'email-no-dmarc': human('dashboard', 'about 5 min'),
  'email-dkim': human('dashboard', 'about 5 min'),
  'email-dns': human('dashboard', 'about 5 min'),
  'supabase-smtp': human('dashboard', 'about 30 min'),
  'email-real-inbox': human('checklist', 'about 5 min'),

  // ---------- monitoring ----------
  'no-error-tracking': human('monitoring', 'about 30 min'),
  'no-error-boundary': code('monitoring', 'about 5 min', 'project'),
  'uptime-monitor': human('monitoring', 'about 5 min'),
  'know-your-logs': human('checklist', 'about 5 min'),
  'store-crash-reports': human('checklist', 'about 5 min'),

  // ---------- legal ----------
  'no-privacy-policy': human('legal-text', 'needs a decision'),
  'no-terms': human('legal-text', 'needs a decision'),
  'no-refund-policy': human('legal-text', 'needs a decision'),
  // A contact page or link is a small change for an AI coding tool (it asks the owner which address to show).
  'no-contact': code('legal-text', 'about 5 min', 'project'),
  'no-account-deletion': code('account', 'about 30 min', 'project'),
  'cookie-consent': human('legal-text', 'needs a decision'),

  // ---------- first impressions ----------
  'default-title': code('polish', 'about 5 min', 'project'),
  'lovable-default-meta': code('polish', 'about 5 min', 'project'),
  'default-favicon': code('polish', 'about 5 min', 'project'),
  'no-description': code('polish', 'about 5 min', 'project'),
  'no-social-preview': code('polish', 'about 5 min', 'project'),
  'hardcoded-localhost': code('polish', 'about 5 min', 'file'),
  'not-found-page': code('polish', 'about 5 min', 'project'),
  'robots-sitemap': code('polish', 'about 5 min', 'project'),
  'phone-test': human('checklist', 'about 5 min'),
  // An app's bundle ID is permanent once the app is published, so the owner decides it: an AI tool must not pick one.
  'mobile-placeholder-app-id': human('polish', 'needs a decision'),
  'android-cleartext-traffic': code('polish', 'about 5 min', 'project'),
  'ios-arbitrary-loads': code('polish', 'about 5 min', 'project'),

  // ---------- checklist items for a person (store listings, device tests, dashboards) ----------
  'failed-and-cancelled': human('checklist', 'about 30 min'),
  'store-listing': human('checklist', 'about 30 min'),
  'store-privacy-labels': human('checklist', 'about 30 min'),
  'store-review-account': human('checklist', 'about 30 min'),
  'device-test': human('checklist', 'about 30 min'),
  'clerk-production-instance': human('checklist', 'about 30 min'),
};
