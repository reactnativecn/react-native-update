import { describe, expect, mock, test } from 'bun:test';
import {
  executeEndpointFallback,
  MAX_ENDPOINT_REQUESTS,
  selectFastestSuccessfulEndpoint,
} from '../endpoint';
import { dedupeEndpoints } from '../updateFlowCore';

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

describe('executeEndpointFallback', () => {
  test('uses a random configured endpoint first and stops after success', async () => {
    const tryEndpoint = mock(async (endpoint: string) =>
      endpoint.toUpperCase()
    );
    const getRemoteEndpoints = mock(async () => ['remote']);

    const result = await executeEndpointFallback({
      configuredEndpoints: ['a', 'b', 'c'],
      getRemoteEndpoints,
      tryEndpoint,
      random: () => 0.5,
    });

    expect(result.endpoint).toBe('b');
    expect(result.value).toBe('B');
    expect(tryEndpoint).toHaveBeenCalledTimes(1);
    expect(getRemoteEndpoints).not.toHaveBeenCalled();
  });

  test('does not fetch the remote list while another configured endpoint works', async () => {
    const tryEndpoint = mock(async (endpoint: string) => {
      if (endpoint === 'a') {
        throw new Error('a failed');
      }
      return `${endpoint}-ok`;
    });
    const getRemoteEndpoints = mock(async () => ['remote']);

    const result = await executeEndpointFallback({
      configuredEndpoints: ['a', 'b'],
      getRemoteEndpoints,
      tryEndpoint,
      random: () => 0,
    });

    expect(result.endpoint).toBe('b');
    expect(getRemoteEndpoints).not.toHaveBeenCalled();
  });

  test('falls back to the remote list, without re-asking failed endpoints, and picks the fastest success', async () => {
    const tryEndpoint = mock(async (endpoint: string) => {
      if (endpoint === 'c') {
        await delay(30);
        return 'c-ok';
      }
      if (endpoint === 'd') {
        await delay(5);
        return 'd-ok';
      }
      throw new Error(`${endpoint} failed`);
    });
    const getRemoteEndpoints = mock(async () => ['b', 'c', 'd', 'a']);

    const result = await executeEndpointFallback({
      configuredEndpoints: ['a', 'b'],
      getRemoteEndpoints,
      tryEndpoint,
      random: () => 0,
      // Launch all candidates at once so the fastest one wins deterministically.
      hedgeDelayMs: 0,
    });

    expect(result.endpoint).toBe('d');
    expect(getRemoteEndpoints).toHaveBeenCalledTimes(1);
    expect(tryEndpoint.mock.calls.map((call) => call[0])).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  test('fetches the remote list only once when everything fails', async () => {
    const tryEndpoint = mock(async (endpoint: string) => {
      throw new Error(`${endpoint} failed`);
    });
    const getRemoteEndpoints = mock(async () => ['c']);

    await expect(
      executeEndpointFallback({
        configuredEndpoints: ['a', 'b'],
        getRemoteEndpoints,
        tryEndpoint,
        random: () => 0,
      })
    ).rejects.toThrow('c failed');
    expect(getRemoteEndpoints).toHaveBeenCalledTimes(1);
  });

  test('keeps the endpoint error when the remote list cannot be fetched', async () => {
    const getRemoteEndpoints = mock(async (): Promise<string[]> => {
      throw new Error('list failed');
    });
    await expect(
      executeEndpointFallback({
        configuredEndpoints: ['a'],
        getRemoteEndpoints,
        tryEndpoint: async () => {
          throw new Error('a failed');
        },
      })
    ).rejects.toThrow('a failed');
    expect(getRemoteEndpoints).toHaveBeenCalledTimes(1);
  });
});

describe('executeEndpointFallback request budget', () => {
  test('asks at most MAX_ENDPOINT_REQUESTS endpoints across all rounds', async () => {
    const tryEndpoint = mock(async (endpoint: string) => {
      throw new Error(`${endpoint} failed`);
    });
    const getRemoteEndpoints = mock(async () =>
      Array.from({ length: 20 }, (_, i) => `r1-${i}`)
    );

    await expect(
      executeEndpointFallback({
        configuredEndpoints: ['a', 'b'],
        getRemoteEndpoints,
        tryEndpoint,
        random: () => 0,
        hedgeDelayMs: 0,
      })
    ).rejects.toThrow('failed');

    expect(tryEndpoint).toHaveBeenCalledTimes(MAX_ENDPOINT_REQUESTS);
    expect(tryEndpoint.mock.calls.map((call) => call[0])).toEqual([
      'a',
      'b',
      'r1-0',
      'r1-1',
      'r1-2',
      'r1-3',
      'r1-4',
      'r1-5',
    ]);
  });

  test('a zero budget issues no request', async () => {
    const tryEndpoint = mock(async () => 'ok');
    await expect(
      executeEndpointFallback({
        configuredEndpoints: ['a'],
        tryEndpoint,
        maxRequests: 0,
      })
    ).rejects.toMatchObject({ code: 'NO_ENDPOINTS' });
    expect(tryEndpoint).not.toHaveBeenCalled();
  });

  test('a success within the budget still wins', async () => {
    const tryEndpoint = mock(async (endpoint: string) => {
      if (endpoint === 'r1-2') {
        return 'ok';
      }
      throw new Error(`${endpoint} failed`);
    });
    const result = await executeEndpointFallback({
      configuredEndpoints: ['a'],
      getRemoteEndpoints: async () => ['r1-0', 'r1-1', 'r1-2'],
      tryEndpoint,
      random: () => 0,
      hedgeDelayMs: 0,
    });
    expect(result.endpoint).toBe('r1-2');
  });
});

describe('selectFastestSuccessfulEndpoint', () => {
  test('returns a hedged fast success without waiting for a slow earlier candidate', async () => {
    const aborted: string[] = [];
    const start = Date.now();
    const result = await selectFastestSuccessfulEndpoint(
      ['slow', 'fast'],
      (endpoint, signal) =>
        new Promise<string>((resolve, reject) => {
          const ms = endpoint === 'slow' ? 2000 : 10;
          const timer = setTimeout(() => resolve(`${endpoint}-ok`), ms);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            aborted.push(endpoint);
            reject(new Error('aborted'));
          });
        }),
      Date.now,
      20
    );
    const elapsed = Date.now() - start;

    expect(result.success?.endpoint).toBe('fast');
    expect(result.success?.value).toBe('fast-ok');
    expect(result.failures).toEqual([]);
    // The whole selection must complete in roughly hedgeDelay + fast-endpoint
    // time, not be gated on the 2s slow endpoint.
    expect(elapsed).toBeLessThan(500);
    // The losing request gets cancelled instead of running to completion.
    expect(aborted).toEqual(['slow']);
  });

  test('sends a single request when the first endpoint answers within the hedge delay', async () => {
    const calls: string[] = [];
    const result = await selectFastestSuccessfulEndpoint(
      ['a', 'b'],
      async (endpoint) => {
        calls.push(endpoint);
        await delay(5);
        return endpoint.toUpperCase();
      },
      Date.now,
      500
    );

    expect(result.success?.endpoint).toBe('a');
    expect(calls).toEqual(['a']);
  });

  test('hedges immediately when an attempt fails before the delay elapses', async () => {
    const start = Date.now();
    const result = await selectFastestSuccessfulEndpoint(
      ['bad', 'good'],
      async (endpoint) => {
        await delay(5);
        if (endpoint === 'bad') {
          throw new Error('bad failed');
        }
        return 'good-ok';
      },
      Date.now,
      2000
    );
    const elapsed = Date.now() - start;

    expect(result.success?.endpoint).toBe('good');
    expect(result.failures.map((failure) => failure.endpoint)).toEqual(['bad']);
    // The failure frees the slot: no waiting out the 2s hedge delay.
    expect(elapsed).toBeLessThan(500);
  });

  test('reports every failure when all candidates fail', async () => {
    const result = await selectFastestSuccessfulEndpoint(
      ['a', 'b'],
      async (endpoint) => {
        throw new Error(`${endpoint} failed`);
      },
      Date.now,
      0
    );

    expect(result.success).toBeUndefined();
    expect(result.failures.map((failure) => failure.endpoint).sort()).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('dedupeEndpoints', () => {
  test('removes duplicate endpoints', () => {
    const result = dedupeEndpoints(['a', 'b', 'a', 'c', 'b']);
    expect(result).toEqual(['a', 'b', 'c']);
  });

  test('preserves the original order of the first occurrence', () => {
    const result = dedupeEndpoints(['c', 'b', 'a', 'c', 'd', 'b']);
    expect(result).toEqual(['c', 'b', 'a', 'd']);
  });

  test('filters out falsy values', () => {
    const result = dedupeEndpoints(['a', null, 'b', undefined, '', 'c']);
    expect(result).toEqual(['a', 'b', 'c']);
  });

  test('returns an empty array when given an empty array', () => {
    const result = dedupeEndpoints([]);
    expect(result).toEqual([]);
  });
});

describe('executeEndpointFallback without endpoints', () => {
  test('rejects with NO_ENDPOINTS and a localized message', async () => {
    const err: any = await executeEndpointFallback({
      configuredEndpoints: [],
      tryEndpoint: async () => 'never',
    }).catch((e) => e);

    expect(err.code).toBe('NO_ENDPOINTS');
    // setup.ts mocks i18n.t to echo the key: the message went through i18n.
    expect(err.message).toBe('error_no_endpoints');
  });
});
