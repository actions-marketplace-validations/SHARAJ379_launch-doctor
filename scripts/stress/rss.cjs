// Preloaded into the scanned process (node --require). Writes the peak memory when it exits.
const { writeFileSync } = require('node:fs');
process.on('exit', () => {
  const file = process.env.STRESS_RSS_FILE;
  if (file) {
    try {
      writeFileSync(file, String(process.resourceUsage().maxRSS));
    } catch {
      // nothing to do
    }
  }
});
