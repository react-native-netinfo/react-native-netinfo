/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @format
 */

import * as PrivateTypes from './privateTypes';
import * as Types from './types';

interface InternetReachabilityCheckHandler {
  promise: Promise<void>;
  cancel: () => void;
}

export default class InternetReachability {
  private _configuration: Types.NetInfoConfiguration;
  private _listener: PrivateTypes.NetInfoInternetReachabilityChangeListener;
  private _isInternetReachable: boolean | null | undefined = undefined;
  private _currentInternetReachabilityCheckHandler: InternetReachabilityCheckHandler | null =
    null;
  private _currentTimeoutHandle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    configuration: Types.NetInfoConfiguration,
    listener: PrivateTypes.NetInfoInternetReachabilityChangeListener,
  ) {
    this._configuration = configuration;
    this._listener = listener;
  }

  private _setIsInternetReachable = (
    isInternetReachable: boolean | null,
  ): void => {
    if (this._isInternetReachable === isInternetReachable) {
      return;
    }

    this._isInternetReachable = isInternetReachable;
    this._listener(this._isInternetReachable);
  };

  private _setExpectsConnection = (expectsConnection: boolean | null): void => {
    this.tearDown();

    if (expectsConnection && this._configuration.reachabilityShouldRun()) {
      // Register the check before notifying a listener that may tear it down.
      this._checkInternetReachability();
      // Set the state to "null" if it was previously false
      if (!this._isInternetReachable) {
        this._setIsInternetReachable(null);
      }
    } else {
      // If we don't expect a connection or don't run reachability check, just change the state to "false"
      this._setIsInternetReachable(false);
    }
  };

  private _checkInternetReachability = (): InternetReachabilityCheckHandler => {
    const controller = new AbortController();
    // Only the latest check may publish its result and schedule the next one
    const isCurrent = (): boolean =>
      this._currentInternetReachabilityCheckHandler === handler;

    const responsePromise = fetch(this._configuration.reachabilityUrl, {
      headers: this._configuration.reachabilityHeaders,
      method: this._configuration.reachabilityMethod,
      cache: 'no-cache',
      signal: controller.signal,
    });

    // Create promise that will reject after the request timeout has been reached
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<Response>((_, reject): void => {
      timeoutHandle = setTimeout(
        (): void => {
          timeoutHandle = null;
          reject('timedout');
        },
        this._configuration.reachabilityRequestTimeout,
      );
    });

    const clearRequestTimeout = (): void => {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
    };

    // Create promise that makes it possible to cancel a pending request through a reject
    // eslint-disable-next-line @typescript-eslint/no-empty-function
    let cancel: () => void = (): void => {};
    const cancelPromise = new Promise<Response>((_, reject): void => {
      cancel = (): void => reject('canceled');
    });

    const promise = Promise.race([
      responsePromise,
      timeoutPromise,
      cancelPromise,
    ])
      .then((response): Promise<boolean> => {
        return this._configuration.reachabilityTest(response);
      })
      .then((result): void => {
        if (!isCurrent()) {
          return;
        }
        this._setIsInternetReachable(result);
        if (!isCurrent()) {
          return;
        }
        const nextTimeoutInterval = this._isInternetReachable
          ? this._configuration.reachabilityLongTimeout
          : this._configuration.reachabilityShortTimeout;
        this._currentTimeoutHandle = setTimeout(
          this._checkInternetReachability,
          nextTimeoutInterval,
        );
      })
      .catch((error: Error | 'timedout' | 'canceled'): void => {
        if ('canceled' === error) {
          controller.abort();
        } else {
          if ('timedout' === error) {
            controller.abort();
          }
          if (!isCurrent()) {
            return;
          }

          this._setIsInternetReachable(false);
          if (!isCurrent()) {
            return;
          }
          this._currentTimeoutHandle = setTimeout(
            this._checkInternetReachability,
            this._configuration.reachabilityShortTimeout,
          );
        }
      })
      // Clear request timeout and propagate any errors
      .then(
        (): void => {
          clearRequestTimeout();
        },
        (error: Error): void => {
          clearRequestTimeout();
          throw error;
        },
      );

    const handler = {promise, cancel};
    this._currentInternetReachabilityCheckHandler = handler;
    return handler;
  };

  public reportConnected = (): void => {
    // Cancel any pending check
    if (this._currentInternetReachabilityCheckHandler !== null) {
      this._currentInternetReachabilityCheckHandler.cancel();
      this._currentInternetReachabilityCheckHandler = null;
    }
    // Cancel any pending timeout
    if (this._currentTimeoutHandle !== null) {
      clearTimeout(this._currentTimeoutHandle);
      this._currentTimeoutHandle = null;
    }

    this._setIsInternetReachable(true);

    this._currentTimeoutHandle = setTimeout(
      this._checkInternetReachability,
      this._configuration.reachabilityLongTimeout,
    );
  };

  public update = (state: PrivateTypes.NetInfoNativeModuleState): void => {
    if (
      typeof state.isInternetReachable === 'boolean' &&
      this._configuration.useNativeReachability
    ) {
      this.tearDown();
      this._setIsInternetReachable(state.isInternetReachable);
    } else {
      this._setExpectsConnection(state.isConnected);
    }
  };

  public currentState = (): boolean | null | undefined => {
    return this._isInternetReachable;
  };

  public tearDown = (): void => {
    // Cancel any pending check
    if (this._currentInternetReachabilityCheckHandler !== null) {
      this._currentInternetReachabilityCheckHandler.cancel();
      this._currentInternetReachabilityCheckHandler = null;
    }

    // Cancel any pending timeout
    if (this._currentTimeoutHandle !== null) {
      clearTimeout(this._currentTimeoutHandle);
      this._currentTimeoutHandle = null;
    }
  };
}
