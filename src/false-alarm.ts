/**
 * `report-false-alarm`: a link to a prefilled GitHub issue. Nothing is sent from here: the user opens the link,
 * reads the text and decides whether to submit it.
 *
 * The text is built only from fixed words, the version, the rule id and its title (from explanations.ts), the severity
 * and a file extension from a fixed list. A finding's own title, message, path and fix prompt are never used: they
 * can hold file names, route names and parts of secrets.
 */
import { posix } from 'node:path';
import { explainRule } from './explanations.js';
import type { Finding } from './types.js';

export const NEW_ISSUE_URL = 'https://github.com/SHARAJ379/Launch-Doctor/issues/new';

/** Only these are ever named: an unusual "extension" could be a piece of a file's name. */
const EXTENSIONS = new Set(
  'ts tsx js jsx mjs cjs mts cts py sql json yaml yml toml html vue svelte astro md txt rules prisma dart swift kt java rb go php sh'.split(
    ' ',
  ),
);

function fileType(file: string | undefined): string {
  if (!file) return 'no file';
  const ext = posix.extname(file).slice(1).toLowerCase();
  return EXTENSIONS.has(ext) ? `.${ext}` : 'other';
}

export function falseAlarmUrl(version: string, finding?: Finding): string {
  const rule = finding && explainRule(finding.id);
  const body = [
    `Launch Doctor version: ${version}`,
    `Check id: ${rule ? finding.id : ''}`,
    `Check title: ${rule ? rule.title : ''}`,
    `Severity: ${finding ? finding.severity : ''}`,
    `Flagged file type: ${finding ? fileType(finding.location?.file) : ''}`,
    '',
    'What was wrong (in your own words):',
    '',
    '',
    'Before you submit: remove anything private. This issue is public. Do not paste keys, passwords, code you cannot share, file paths or customer data.',
  ].join('\n');
  const title = rule ? `False alarm: ${finding.id}` : 'False alarm';
  return `${NEW_ISSUE_URL}?${new URLSearchParams({ title, body })}`;
}
