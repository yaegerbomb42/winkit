import { report } from "./season/counts";
import { openStore } from "./season/store";

/* `node server/dist/counts.js 14` prints the play counts of the last 14 days. Only somebody on this machine can run it. */
const DAYS = 14, asked = Math.floor(Number(process.argv[2])), store = openStore(process.env.DATA_DIR || null);
console.log(report(store.counts(asked > 0 ? asked : DAYS))); store.close();
