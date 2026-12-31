/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @format
 */

import defaultConfiguration from '../internal/defaultConfiguration';
import NativeInterface from '../internal/nativeInterface';
import {
  DEVICE_CONNECTIVITY_EVENT,
  NetInfoNativeModuleState,
} from '../internal/privateTypes';
import State from '../internal/state';
import {NetInfoConfiguration, NetInfoStateType} from '../internal/types';

const nativeState = (
  overrides: Record<string, unknown> = {},
): NetInfoNativeModuleState =>
  ({
    type: NetInfoStateType.wifi,
    isConnected: true,
    details: {},
    ...overrides,
  }) as unknown as NetInfoNativeModuleState;

jest.mock('../internal/nativeModule');

describe('State', () => {
  let originalFetch: typeof fetch;
  let fetchMock: jest.Mock;
  let pendingLookups: ((state: NetInfoNativeModuleState) => void)[];
  let state: State | undefined;

  const resolveLookups = (result: NetInfoNativeModuleState): void =>
    pendingLookups.splice(0).forEach((resolve) => resolve(result));

  const createState = (
    configuration: Partial<NetInfoConfiguration> = {},
  ): State => {
    state = new State({...defaultConfiguration, ...configuration});
    return state;
  };

  beforeEach(() => {
    originalFetch = global.fetch;
    pendingLookups = [];
    fetchMock = jest.fn(() => new Promise<Response>(() => undefined));
    global.fetch = fetchMock;
    jest.spyOn(NativeInterface, 'getCurrentState').mockImplementation(
      () =>
        new Promise((resolve) => {
          pendingLookups.push(resolve);
        }),
    );
  });

  afterEach(() => {
    state?.tearDown();
    state = undefined;
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('after tearDown', () => {
    it('does not start a reachability check when a pending lookup resolves', async () => {
      const manager = createState();
      const pending = manager.latest();
      manager.tearDown();

      resolveLookups(nativeState());
      await pending;

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not start a reachability check for a queued native event', () => {
      const addListener = jest.spyOn(
        NativeInterface.eventEmitter,
        'addListener',
      );
      const manager = createState();
      const call = addListener.mock.calls.find(
        ([eventName]) => eventName === DEVICE_CONNECTIVITY_EVENT,
      );
      const deliverEvent = call?.[1] as (
        event: NetInfoNativeModuleState,
      ) => void;
      manager.tearDown();

      deliverEvent(nativeState());

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ['connected', nativeState(), {}, null],
      ['disconnected', nativeState({isConnected: false}), {}, false],
      [
        'native reachability',
        nativeState({isInternetReachable: true}),
        {useNativeReachability: true},
        true,
      ],
      [
        'ignored native reachability',
        nativeState({isInternetReachable: true}),
        {useNativeReachability: false},
        null,
      ],
      [
        'disabled reachability check',
        nativeState(),
        {reachabilityShouldRun: () => false},
        false,
      ],
    ])(
      'still settles a pending lookup with a valid state: %s',
      async (_, input, configuration, isInternetReachable) => {
        const manager = createState(configuration);
        const pending = manager.latest();
        manager.tearDown();

        resolveLookups(input);

        await expect(pending).resolves.toEqual({...input, isInternetReachable});
      },
    );
  });

  describe('initial callback', () => {
    it('is not sent to a listener that was removed before the lookup resolved', async () => {
      const manager = createState();
      const removed = jest.fn();
      const active = jest.fn();
      manager.add(removed);
      manager.add(active);
      manager.remove(removed);

      resolveLookups(nativeState());
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(removed).not.toHaveBeenCalled();
      expect(active).toHaveBeenCalledWith(
        expect.objectContaining({isConnected: true, isInternetReachable: null}),
      );
      expect(fetchMock).toHaveBeenCalled();
    });
  });
});
