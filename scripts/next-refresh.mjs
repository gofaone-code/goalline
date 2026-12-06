// How many minutes until the next data refresh: soon while matches are on or about to start,
// less often when the next kick-off is hours away, 0 = leave it to the cron schedule.
// node scripts/next-refresh.mjs site/data/fixtures.json
import fs from "fs";
const fx = JSON.parse(fs.readFileSync(process.argv[2] || "site/data/fixtures.json", "utf8"));
const now = Date.now() / 1000;
let live = false, next = Infinity;
for (const m of fx.matches || []) {
  if (m.postponed || m.done) continue;
  if (m.state === "in" || (m.t <= now && now < m.t + 3 * 3600)) live = true;
  else if (m.t > now) next = Math.min(next, m.t);
}
const mins = live || next - now < 3 * 3600 ? 40 : next - now < 12 * 3600 ? 90 : 0;
console.log(mins);
