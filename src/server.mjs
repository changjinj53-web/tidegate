#!/usr/bin/env node
/**
 * Tidegate local dashboard server (no dependencies).
 *
 *   npm run serve            → http://localhost:3000
 *
 * GET /                      dashboard (web/index.html)
 * GET /api/scenarios         deterministic fixture scenario list
 * GET /api/state?scenario=…  evaluate a proposal
 *     scenario=live (default)  live Hyperliquid book + CoinGecko quote
 *     scenario=<fixture id>    recorded 2026-12-18 fixture scenario
 *   &side=buy|sell  &sizeUsd=25000
 */

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { evaluateGuard, DEFAULT_POLICY } from './guard.mjs';
import { buildScenarios, loadFixtures } from './scenarios.mjs';
import { liveState } from './live.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(HERE, '..', 'web');
const PORT = Number(process.env.PORT ?? 3000);

const fixtures = loadFixtures();
const scenarios = buildScenarios(fixtures);

let liveCache = null; // { ts, data, key }
const LIVE_TTL_MS = 8_000;

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}

function compactBook(book) {
  const bids = (book.bids ?? []).slice(0, 8);
  const asks = (book.asks ?? []).slice(0, 8);
  return { coin: book.coin, timeMs: book.timeMs, bids, asks, levels: [book.bids?.length ?? 0, book.asks?.length ?? 0] };
}

function stateFromFixture(s, side, sizeUsd) {
  const decision = evaluateGuard({ book: s.book, cg: s.cg, side, sizeUsd, nowMs: s.nowMs });
  return {
    mode: 'fixture',
    scenario: s.id,
    scenarioTitle: s.title,
    scenarioDescription: s.description,
    expectedAction: s.expect,
    generatedAtMs: s.nowMs,
    book: compactBook(s.book),
    cg: s.cg,
    decision,
  };
}

async function handleState(url) {
  const scenarioId = url.searchParams.get('scenario') || 'live';
  const side = url.searchParams.get('side') === 'buy' ? 'buy' : 'sell';
  const sizeParam = Number(url.searchParams.get('sizeUsd') ?? 25_000);
  const sizeUsd = Number.isFinite(sizeParam) && sizeParam >= 0 ? sizeParam : 25_000;

  if (scenarioId === 'live') {
    const key = `${side}:${sizeUsd}`;
    const now = Date.now();
    if (liveCache && liveCache.key === key && now - liveCache.ts < LIVE_TTL_MS) {
      return { ...liveCache.data, cached: true };
    }
    const live = await liveState({ side, sizeUsd, nowMs: now });
    const out = {
      ...live,
      scenario: 'live',
      scenarioTitle: 'Live market',
      scenarioDescription: 'Live Hyperliquid Info API book mirror + CoinGecko quote',
      book: compactBook(live.book),
    };
    liveCache = { ts: now, key, data: out };
    return out;
  }

  const s = scenarios.find((x) => x.id === scenarioId);
  if (!s) throw new Error(`unknown scenario: ${scenarioId}`);
  // Overrides from the controls are ignored for fixture scenarios (they encode their
  // own request); the UI disables the size/side inputs in fixture mode.
  return stateFromFixture(s, side, sizeUsd);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method !== 'GET') {
      res.writeHead(405);
      res.end('method not allowed');
      return;
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = readFileSync(path.join(WEB_DIR, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    if (url.pathname === '/api/scenarios') {
      sendJson(res, 200, {
        policy: DEFAULT_POLICY,
        scenarios: scenarios.map((s) => ({
          id: s.id,
          title: s.title,
          description: s.description,
          expect: s.expect,
          side: s.side,
          sizeUsd: s.sizeUsd,
        })),
      });
      return;
    }
    if (url.pathname === '/api/state') {
      sendJson(res, 200, await handleState(url));
      return;
    }
    if (url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Tidegate dashboard: http://127.0.0.1:${PORT}`);
});
