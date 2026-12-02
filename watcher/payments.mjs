import { expectedPaymentMoney, sumMoney } from './money.mjs';
import { contextKey } from './history.mjs';

export const LOOKBACK_MS = 2 * 60 * 60 * 1000;
const PAGE_SIZE = 100;
const AMOUNT_FIELDS = ' snapshotAmountDetails { total currency }';
const AMOUNT_FAILURES = new Set(['PERMISSION_DENIED', 'INVALID_QUERY', 'REMOTE_ERROR']);
const AUTH_FAILURES = new Set(['AUTH_REQUIRED', 'AUTH_FAILED', 'INVALID_CONFIG', 'CONFIG_VERSION_UNSUPPORTED', 'INVALID_KEY']);
const filter = '{ status: { eq: "succeeded" }, createdAt: { gte: $from, lte: $through } }';
const totalFields = `total: paymentsCount(filter: ${filter})`;
const countQuery = `query DesktopPaymentCount($from: String!, $through: String!) { ${totalFields} }`;
const pageFields = `items: payments(limit: $limit, offset: $offset, filter: ${filter}, orderBy: [created_at_asc]) { id status createdAt${AMOUNT_FIELDS} }`;
const queryArguments = '$limit: Int!, $offset: Int!, $from: String!, $through: String!';
const firstPageQuery = `query DesktopPaymentSnapshot(${queryArguments}) { identity: me { id } ${totalFields} ${pageFields} }`;
const pageQuery = `query DesktopPaymentPage(${queryArguments}) { ${pageFields} }`;

function incomplete() {
  return Object.assign(new Error('Incomplete payment snapshot'), { code: 'INCOMPLETE_SCAN' });
}

function readCount(data) {
  const total = data?.total;
  if (!Number.isSafeInteger(total) || total < 0) throw incomplete();
  return total;
}

function addPage(rows, items, total, offset, started) {
  if (!Array.isArray(items) || items.length !== Math.min(total - offset, PAGE_SIZE)) throw incomplete();
  for (const payment of items) {
    const { id, status, createdAt, snapshotAmountDetails } = payment ?? {};
    if (typeof id !== 'string' || !/^PAY_[A-Za-z0-9]+$/.test(id) || status !== 'succeeded' || rows.has(id)) {
      throw incomplete();
    }
    const created = typeof createdAt === 'string' ? Date.parse(createdAt) : NaN;
    if (!Number.isSafeInteger(created) || created < started - LOOKBACK_MS || created > started) throw incomplete();
    rows.set(id, { createdAt: created, money: expectedPaymentMoney(snapshotAmountDetails) });
  }
}

/** Reads a complete fixed-window snapshot and verifies the same authenticated context on each request. */
export async function scanPayments({ read, started, canReadAmount, onAmountUnavailable }) {
  const window = {
    from: new Date(started - LOOKBACK_MS).toISOString(),
    through: new Date(started).toISOString(),
  };
  let context;
  async function query(document, variables) {
    const result = await read(document, { ...window, ...variables });
    const { apiOrigin, merchantId, environment } = result?.context ?? {};
    if (typeof apiOrigin !== 'string' || !apiOrigin || typeof merchantId !== 'string' || !merchantId
      || (environment !== 'test' && environment !== 'prod')) {
      throw Object.assign(new Error('Unverified CLI query context'), { code: 'ENVIRONMENT_MISMATCH' });
    }
    if (!context) {
      if (result.data?.identity?.id !== merchantId) {
        throw Object.assign(new Error('Unverified CLI merchant'), { code: 'AUTH_FAILED' });
      }
      context = { apiOrigin, merchantId, environment };
    } else if (contextKey(context) !== contextKey(result.context)) {
      throw Object.assign(new Error('CLI query context changed'), { code: 'ENVIRONMENT_MISMATCH' });
    }
    return result.data;
  }

  async function page(document, offset) {
    const variables = { limit: PAGE_SIZE, offset };
    const basic = document.replace(AMOUNT_FIELDS, '');
    if (!canReadAmount()) return query(basic, variables);
    try {
      return await query(document, variables);
    } catch (error) {
      if (!AMOUNT_FAILURES.has(error?.code)) throw error;
      const result = await query(basic, variables);
      onAmountUnavailable();
      return result;
    }
  }

  const first = await page(firstPageQuery, 0);
  const total = readCount(first);
  const rows = new Map();
  addPage(rows, first.items, total, 0, started);
  for (let offset = PAGE_SIZE; offset < total; offset += PAGE_SIZE) {
    addPage(rows, (await page(pageQuery, offset)).items, total, offset, started);
  }
  if (total !== readCount(await query(countQuery)) || rows.size !== total) throw incomplete();
  return { context, rows };
}

export function pendingCelebration(rows, payments, generation, now) {
  const ready = [...rows].filter(([id]) => payments[id]?.pending && payments[id].createdAt + LOOKBACK_MS >= now);
  if (!ready.length) return undefined;
  const amounts = ready.flatMap(([, row]) => row.money ? [row.money] : []);
  return {
    ids: ready.map(([id]) => id),
    expiresAt: ready.reduce((expiry, [id]) => Math.min(expiry, payments[id].createdAt + LOOKBACK_MS), Infinity),
    action: {
      version: 1,
      type: 'celebrate',
      generation,
      count: ready.length,
      durationMs: 3200,
      amounts: sumMoney(amounts),
      unavailableAmountCount: ready.length - amounts.length,
    },
  };
}

export function failureStatus(code) {
  if (AUTH_FAILURES.has(code)) return ['auth_required', 'Log in with the Pancake CLI, then reconnect.'];
  switch (code) {
    case 'ENVIRONMENT_MISMATCH':
    case 'ENVIRONMENT_UNVERIFIED': return ['environment_unverified', 'The API did not verify the selected environment.'];
    case 'CLI_MISSING': return ['cli_missing', 'Install Pancake CLI and Node.js, then reconnect.'];
    case 'CLI_INCOMPATIBLE': return ['cli_incompatible', 'Update Pancake CLI to use background queries.'];
    case 'RATE_LIMITED': return ['recovering', 'Payment checks are rate limited. Waiting before retrying.'];
    case 'INCOMPLETE_SCAN': return ['recovering', 'Payment data is changing. Retrying a complete check.'];
    default: return ['recovering', 'Connection unavailable. Retrying without advancing payment history.'];
  }
}
