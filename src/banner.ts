/**
 * The ASCII banner shown at the top of an interactive full scan.
 *
 * Pre-rendered in the "ANSI Shadow" figlet font (two lines, because one line would be about 100
 * columns wide and wrap in an 80-column terminal). It is a plain string constant on purpose: no
 * figlet dependency. The test suite checks the shape (width, line count); the letters were checked
 * against the real font when it was added.
 */
export const BANNER: readonly string[] = [
  '██╗      █████╗ ██╗   ██╗███╗   ██╗ ██████╗██╗  ██╗',
  '██║     ██╔══██╗██║   ██║████╗  ██║██╔════╝██║  ██║',
  '██║     ███████║██║   ██║██╔██╗ ██║██║     ███████║',
  '██║     ██╔══██║██║   ██║██║╚██╗██║██║     ██╔══██║',
  '███████╗██║  ██║╚██████╔╝██║ ╚████║╚██████╗██║  ██║',
  '╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═══╝ ╚═════╝╚═╝  ╚═╝',
  '',
  '██████╗  ██████╗  ██████╗████████╗ ██████╗ ██████╗',
  '██╔══██╗██╔═══██╗██╔════╝╚══██╔══╝██╔═══██╗██╔══██╗',
  '██║  ██║██║   ██║██║        ██║   ██║   ██║██████╔╝',
  '██║  ██║██║   ██║██║        ██║   ██║   ██║██╔══██╗',
  '██████╔╝╚██████╔╝╚██████╗   ██║   ╚██████╔╝██║  ██║',
  '╚═════╝  ╚═════╝  ╚═════╝   ╚═╝    ╚═════╝ ╚═╝  ╚═╝',
];

/** Spaces in front of every banner line (the same indent as the rest of the report). */
export const BANNER_INDENT = '  ';

/** Columns the terminal needs to show the banner without wrapping. */
export const BANNER_WIDTH = BANNER_INDENT.length + Math.max(...BANNER.map((l) => l.length));

export interface BannerContext {
  /** The caller's say-so: this is a full scan with none of --json, --ci, --sarif, --out, --changed, --staged, --pr-comment or --no-banner. */
  wanted: boolean;
  isTTY: boolean;
  columns: number | undefined;
  env: NodeJS.ProcessEnv;
}

/** Show the banner only on an interactive terminal that is wide enough, and never in CI. */
export function shouldShowBanner(ctx: BannerContext): boolean {
  if (!ctx.wanted || !ctx.isTTY) return false;
  if (ctx.env.CI || ctx.env.GITHUB_ACTIONS) return false;
  return (ctx.columns ?? 0) >= BANNER_WIDTH;
}
