/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @format
 */

import fetchMock from 'jest-fetch-mock';
import NetInfo from '../index';
import {NetInfoStateType} from '../internal/types';

fetchMock.enableMocks();
jest.mock('../internal/nativeModule');
const mockNativeModule = jest.requireMock('../internal/nativeModule').default;

const cellular = {
  type: NetInfoStateType.cellular,
  isConnected: true,
  details: {isConnectionExpensive: true},
};
const wifi = {
  type: NetInfoStateType.wifi,
  isConnected: false,
  details: null,
};

function mockStates(states: {current: object; wifi: object}): void {
  mockNativeModule.getCurrentState.mockImplementation(
    async (requestedInterface?: string) =>
      requestedInterface === 'wifi' ? states.wifi : states.current,
  );
}

describe('fetch with a requested interface', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    fetchMock.resetMocks();
    fetchMock.mockResponse('', {status: 204});
    mockNativeModule.getCurrentState.mockReset();
  });

  afterEach(() => {
    NetInfo.configure({});
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  async function start(): Promise<void> {
    NetInfo.configure({
      reachabilityTest: async (response) => response.status === 204,
    });
    await NetInfo.fetch();
    await jest.advanceTimersByTimeAsync(0);
    expect((await NetInfo.fetch()).isInternetReachable).toBe(true);
  }

  it('keeps the current reachability when that interface is disconnected', async () => {
    mockStates({current: cellular, wifi});
    await start();
    const listener = jest.fn();
    const unsubscribe = NetInfo.addEventListener(listener);
    listener.mockClear();

    const state = await NetInfo.fetch('wifi');
    await jest.advanceTimersByTimeAsync(0);

    expect(state).toEqual({...wifi, isInternetReachable: false});
    expect(listener).not.toHaveBeenCalled();
    expect(await NetInfo.fetch()).toEqual({
      ...cellular,
      isInternetReachable: true,
    });
    unsubscribe();
  });

  it('returns the reachability the native side gives for that interface', async () => {
    mockStates({
      current: {...cellular, isInternetReachable: true},
      wifi: {...wifi, isConnected: true, isInternetReachable: false},
    });
    await start();

    expect((await NetInfo.fetch('wifi')).isInternetReachable).toBe(false);
    expect((await NetInfo.fetch()).isInternetReachable).toBe(true);
  });

  it('uses the current reachability when that interface is connected', async () => {
    mockStates({current: cellular, wifi: {...wifi, isConnected: true}});
    await start();

    expect((await NetInfo.fetch('wifi')).isInternetReachable).toBe(true);
  });
});
