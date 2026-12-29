/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @format
 */

import defaultConfiguration from '../internal/defaultConfiguration';
import InternetReachability from '../internal/internetReachability';
import type {NetInfoNativeModuleState} from '../internal/privateTypes';
import {NetInfoStateType} from '../internal/types';

describe('InternetReachability', () => {
  let hadFetch: boolean;
  let originalFetch: typeof fetch | undefined;

  beforeEach(() => {
    jest.useFakeTimers();
    hadFetch = 'fetch' in global;
    originalFetch = global.fetch;
    Object.defineProperty(global, 'fetch', {
      configurable: true,
      writable: true,
      value: jest.fn(() => new Promise<Response>(() => undefined)),
    });
  });

  afterEach(() => {
    if (hadFetch) {
      global.fetch = originalFetch as typeof fetch;
    } else {
      Reflect.deleteProperty(global, 'fetch');
    }
    jest.restoreAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('does not clear a request timeout after it has fired', async () => {
    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');
    const listener = jest.fn();
    const internetReachability = new InternetReachability(
      {
        ...defaultConfiguration,
        useNativeReachability: false,
        reachabilityRequestTimeout: 100,
        reachabilityShortTimeout: 1_000,
      },
      listener,
    );

    internetReachability.update({
      type: 'wifi',
      isConnected: true,
    } as NetInfoNativeModuleState);
    await jest.advanceTimersByTimeAsync(100);

    expect(listener).toHaveBeenLastCalledWith(false);
    expect(clearTimeoutSpy).not.toHaveBeenCalled();

    internetReachability.tearDown();
  });
});

describe('InternetReachability polling', () => {
  interface FakeRequest {
    signal: AbortSignal;
    open: boolean;
    respond: (status: number) => void;
  }

  const SHORT_TIMEOUT = 5000;
  const LONG_TIMEOUT = 15000;
  const REQUEST_TIMEOUT = 15000;

  const CONNECTED = {
    type: NetInfoStateType.wifi,
    isConnected: true,
    details: {},
  } as unknown as NetInfoNativeModuleState;

  let originalFetch: typeof fetch;
  let requests: FakeRequest[];

  const openRequests = (): number => requests.filter((r) => r.open).length;
  const advance = (ms: number): Promise<void> =>
    jest.advanceTimersByTimeAsync(ms);

  const isNoContent = (response: Response): Promise<boolean> =>
    Promise.resolve(response.status === 204);

  function createReachability(
    reachabilityTest: (response: Response) => Promise<boolean> = isNoContent,
  ): {reachability: InternetReachability; listener: jest.Mock} {
    const listener = jest.fn();
    const reachability = new InternetReachability(
      {
        ...defaultConfiguration,
        reachabilityShortTimeout: SHORT_TIMEOUT,
        reachabilityLongTimeout: LONG_TIMEOUT,
        reachabilityRequestTimeout: REQUEST_TIMEOUT,
        reachabilityTest,
      },
      listener,
    );
    return {reachability, listener};
  }

  beforeEach(() => {
    jest.useFakeTimers();
    originalFetch = global.fetch;
    requests = [];
    global.fetch = jest.fn(
      (_url: RequestInfo, init?: RequestInit): Promise<Response> =>
        new Promise<Response>((resolve, reject) => {
          const request: FakeRequest = {
            signal: init?.signal as AbortSignal,
            open: true,
            respond: (status: number): void => {
              request.open = false;
              resolve({status} as Response);
            },
          };
          request.signal.addEventListener('abort', () => {
            request.open = false;
            reject(new Error('aborted'));
          });
          requests.push(request);
        }),
    ) as jest.Mock;
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  it('cancels a check started by the polling timer when the state updates', async () => {
    const {reachability, listener} = createReachability();
    reachability.update(CONNECTED);
    requests[0].respond(204);
    await advance(LONG_TIMEOUT);
    expect(listener).toHaveBeenLastCalledWith(true);

    // The polling timer has started a second check.
    expect(requests).toHaveLength(2);
    expect(openRequests()).toBe(1);

    // A state update (for example NetInfo.refresh()) arrives while it runs.
    reachability.update(CONNECTED);
    await advance(0);

    expect(requests).toHaveLength(3);
    expect(requests[1].signal.aborted).toBe(true);
    expect(openRequests()).toBe(1);

    reachability.tearDown();
  });

  it('does not accumulate checks when the state updates every 30 s and requests hang', async () => {
    const {reachability} = createReachability();
    reachability.update(CONNECTED);

    let maxOpen = openRequests();
    for (let second = 1; second <= 600; second++) {
      await advance(1000);
      if (second % 30 === 0) {
        reachability.update(CONNECTED);
        await advance(0);
      }
      maxOpen = Math.max(maxOpen, openRequests());
    }

    expect(maxOpen).toBe(1);

    reachability.tearDown();
    await advance(0);
    expect(openRequests()).toBe(0);
  });

  it('does not publish or schedule a check after tearDown while reachabilityTest is pending', async () => {
    let resolveTest: (result: boolean) => void = () => undefined;
    const reachabilityTest = jest.fn(
      (): Promise<boolean> =>
        new Promise<boolean>((resolve) => {
          resolveTest = resolve;
        }),
    );
    const {reachability, listener} = createReachability(reachabilityTest);
    reachability.update(CONNECTED);
    requests[0].respond(204);
    await advance(0);
    expect(reachabilityTest).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(null);

    reachability.tearDown();
    resolveTest(true);
    await advance(LONG_TIMEOUT + SHORT_TIMEOUT);

    expect(listener).not.toHaveBeenCalledWith(true);
    expect(requests).toHaveLength(1);
  });

  it('ignores the late result of a check replaced by a newer one', async () => {
    let resolveTest: (result: boolean) => void = () => undefined;
    const reachabilityTest = jest.fn(
      (): Promise<boolean> =>
        new Promise<boolean>((resolve) => {
          resolveTest = resolve;
        }),
    );
    const {reachability, listener} = createReachability(reachabilityTest);
    reachability.update(CONNECTED);
    requests[0].respond(204);
    await advance(0);

    // A new check starts while the first one is still in reachabilityTest.
    reachability.update(CONNECTED);
    resolveTest(true);
    await advance(LONG_TIMEOUT);

    expect(listener).not.toHaveBeenCalledWith(true);
    // Only the second check and its own retry timer remain.
    expect(requests).toHaveLength(2);

    reachability.tearDown();
  });

  it('does not schedule another check when a listener tears down on the result', async () => {
    const {reachability, listener} = createReachability();
    listener.mockImplementation((isReachable: boolean | null) => {
      if (isReachable === true) {
        reachability.tearDown();
      }
    });
    reachability.update(CONNECTED);
    requests[0].respond(204);
    await advance(LONG_TIMEOUT + SHORT_TIMEOUT);

    expect(listener).toHaveBeenCalledWith(true);
    expect(requests).toHaveLength(1);
  });

  it('cancels the first check when a listener tears down on the initial unknown state', async () => {
    const {reachability, listener} = createReachability();
    listener.mockImplementation((isReachable: boolean | null) => {
      if (isReachable === null) {
        reachability.tearDown();
      }
    });

    reachability.update(CONNECTED);
    await advance(REQUEST_TIMEOUT + SHORT_TIMEOUT);

    expect(listener.mock.calls).toEqual([[null]]);
    expect(requests).toHaveLength(1);
    expect(requests[0].signal.aborted).toBe(true);
  });

  it('cancels a timer-started request when native reachability takes over', async () => {
    const {reachability, listener} = createReachability();
    reachability.update(CONNECTED);
    requests[0].respond(204);
    await advance(LONG_TIMEOUT);
    expect(requests).toHaveLength(2);

    reachability.update({...CONNECTED, isInternetReachable: false});
    await advance(REQUEST_TIMEOUT + SHORT_TIMEOUT);

    expect(listener.mock.calls).toEqual([[null], [true], [false]]);
    expect(requests).toHaveLength(2);
    expect(requests[1].signal.aborted).toBe(true);
  });

  it('ignores a pending custom test result when native reachability takes over', async () => {
    let resolveTest: (result: boolean) => void = () => undefined;
    const reachabilityTest = jest.fn(
      (): Promise<boolean> =>
        new Promise<boolean>((resolve) => {
          resolveTest = resolve;
        }),
    );
    const {reachability, listener} = createReachability(reachabilityTest);
    reachability.update(CONNECTED);
    requests[0].respond(204);
    await advance(0);
    expect(reachabilityTest).toHaveBeenCalledTimes(1);

    reachability.update({...CONNECTED, isInternetReachable: false});
    resolveTest(true);
    await advance(LONG_TIMEOUT);

    expect(listener.mock.calls).toEqual([[null], [false]]);
    expect(requests).toHaveLength(1);
  });

  it('clears the scheduled poll when native reachability takes over', async () => {
    const {reachability, listener} = createReachability();
    reachability.update(CONNECTED);
    requests[0].respond(204);
    await advance(0);
    expect(listener).toHaveBeenLastCalledWith(true);

    // Native reachability can take over without changing the reported value.
    reachability.update({...CONNECTED, isInternetReachable: true});
    await advance(LONG_TIMEOUT);

    expect(listener.mock.calls).toEqual([[null], [true]]);
    expect(requests).toHaveLength(1);
  });
});
