#!/usr/bin/env node
/**
 * Local dry run of the weekly CAFE email with FAKE data - nothing is read from Firestore
 * and nothing is sent. Writes the email HTML, a text copy and the two CSV files.
 *
 *   cd functions && npm run report:dry-run            # -> functions/dry-run-out/
 *   node scripts/cafe-report-dry-run.js <out-dir>
 */
const path = require('path');
const { runWeeklyCafeReport } = require('../cafe-report/run');
const fx = require('../test/fixtures/fake-cafe-week');

const outDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dry-run-out'));

runWeeklyCafeReport({ data: fx.data, now: fx.RUN_AT, dryRun: true, outDir })
    .then(res => console.log(`Open ${res.file}`))
    .catch(err => { console.error(err); process.exit(1); });
