#!/usr/bin/env node
/**
 * Offline demo: run the Tidegate guard over the recorded fixtures and every scenario.
 * No network needed. Exit code 0 when all scenarios land on their expected action.
 *
 *   npm run demo
 */

import { evaluateGuard } from './guard.mjs';
import { buildScenarios, loadFixtures } from './scenarios.mjs';
import { round } from './math.mjs';

function fmtUsd(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return '$' + Math.round(n).toLocaleString('en-US');
}

function fmtNum(n, d = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return round(n, d).toFixed(d);
}

export function runAllScenarios(fixtures = loadFixtures()) {
  const scenarios = buildScenarios(fixtures);
  return scenarios.map((s) => {
    const decision = evaluateGuard({
      book: s.book,
      cg: s.cg,
      side: s.side,
      sizeUsd: s.sizeUsd,
      nowMs: s.nowMs,
    });
    return { ...s, decision, pass: decision.action === s.expect };
  });
}

function main() {
  const rows = runAllScenarios();
  console.log('Tidegate — rebalance guard scenario run (recorded 2026-12-18 fixtures)');
  console.log('='.repeat(100));
  let failed = 0;
  for (const row of rows) {
    const d = row.decision;
    const ok = row.pass ? 'PASS' : 'FAIL';
    if (!row.pass) failed += 1;
    console.log(`\n[${ok}] ${row.title}`);
    console.log(`       ${row.description}`);
    console.log(
      `       side=${row.side} requested=${fmtUsd(row.sizeUsd)} approved=${fmtUsd(d.approvedSizeUsd)} ` +
        `action=${d.action} reason=${d.reason} (expected ${row.expect})`,
    );
    console.log(
      `       mark=${fmtNum(d.markPrice, 4)} cg=${fmtNum(d.cgPrice, 4)} divergence=${fmtNum(d.divergenceBps)}bps ` +
        `slippage=${fmtNum(d.slippageBps)}bps depth=${fmtUsd(d.depthUsd)} cap=${fmtUsd(d.capSizeUsd)}`,
    );
    console.log(
      `       el1Age=${fmtNum(d.el1AgeSeconds, 1)}s cgAge=${fmtNum(d.cgAgeSeconds, 1)}s ` +
        `spread=${fmtNum(d.spreadBps)}bps`,
    );
  }
  console.log('\n' + '='.repeat(100));
  console.log(`${rows.length - failed}/${rows.length} scenarios matched their expected action.`);
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
