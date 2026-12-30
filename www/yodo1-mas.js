/**
 * VERSOR — Yodo1 MAS Integration Module (Capacitor 7)
 *
 * Bridges Versor's HTML/CSS/JS game loop to the native Capacitor plugin
 * `Yodo1Mas` (plugins/capacitor-yodo1-mas, backed by com.yodo1.mas:full:4.18.2).
 *
 * Safe on both native Android and standard web browsers / offline mode.
 * Test advertisements are controlled via the Yodo1 MAS Dashboard
 * (Management > Games > Manage > Test Mode + Management > Testing > Test Devices).
 */
(function (root) {
  'use strict';

  var DEFAULT_CONFIG = {
    sdkVersion: '4.18.2',
    // Set to true during development; Yodo1 MAS test delivery is enforced in the MAS Dashboard.
    testModeExpected: true,
    placements: {
      banner: 'menu_banner',
      interstitial: 'run_complete',
      rewardedGems: 'free_gems',
      rewardedContinue: 'continue_run',
      rewardedFuel: 'free_fuel'
    },
    banner: {
      enabled: true,
      size: 'banner', // 320x50 matches Versor #menuAdSlot
      defaultHeightDp: 50
    },
    interstitial: {
      enabled: true,
      frequencyCapRuns: 5,
      minIntervalMs: 90000,
      safetyTimeoutMs: 25000
    },
    rewards: {
      gemsAmount: 25,
      fuelAmount: 1 // Reserved for future Free Fuel rewarded ad button
    },
    privacy: {
      enableUserPrivacyDialog: true,
      enableUMP: true,
      privacyPolicyUrl: '',
      userAgreementUrl: ''
    },
    diagnosticLogging: true
  };

  function createAdController(opts) {
    var options = opts || {};
    var config = options.config || DEFAULT_CONFIG;
    var getPlugin = options.getPlugin || detectNativePlugin;
    var getRewards = options.getRewards || function () { return root.VersorRewards || null; };
    var getCrashId = options.getCrashId || function () {
      return root.VersorCrashState && typeof root.VersorCrashState.getCrashId === 'function'
        ? root.VersorCrashState.getCrashId()
        : null;
    };
    var onBannerUi = options.onBannerUi || defaultBannerUi;
    var onConsentGeography = options.onConsentGeography || defaultConsentGeographyUi;
    var onFullscreenChange = options.onFullscreenChange || defaultFullscreenAudio;
    var now = options.now || function () { return Date.now(); };
    var setTimer = options.setTimer || function (fn, ms) { return setTimeout(fn, ms); };
    var clearTimer = options.clearTimer || function (id) { clearTimeout(id); };
    var logger = options.logger || createLogger(config.diagnosticLogging);

    var state = {
      isNative: false,
      plugin: null,
      listenersRegistered: false,
      initialized: false,
      initializing: null,
      consentFlowUserGeography: 'UNKNOWN',
      userAge: 0,
      lastInitError: null,

      // Screen state
      inGameplay: false,
      modalHiddenCount: 0,
      bannerDesired: true,
      bannerVisible: false,
      bannerHeightDp: config.banner.defaultHeightDp,

      // Ad state
      isAdOpen: false,
      rewardedBusy: false,
      rewardedLoaded: false,
      interstitialLoaded: false,

      // Interstitial frequency cap
      completedRuns: 0,
      interstitialPending: false,
      lastInterstitialAt: 0,
      pendingAfterInterstitial: null,
      interstitialSafetyTimer: null,

      // Reward tracking (deduplication & per-crash continue lock)
      attemptSeq: 0,
      activeAttempt: null, // { id, type, placement, crashId, earned, rewardGranted, settled, callback, token }
      grantedTokens: {},
      usedContinueCrashIds: {}
    };

    function syncPlugin() {
      var detected = getPlugin();
      state.isNative = Boolean(detected);
      state.plugin = detected || null;
      return state.plugin;
    }

    function registerListenersOnce() {
      if (state.listenersRegistered || !state.plugin || typeof state.plugin.addListener !== 'function') {
        return;
      }
      state.listenersRegistered = true;

      state.plugin.addListener('masInitialized', function (ev) {
        if (ev && ev.success) {
          state.initialized = true;
          state.lastInitError = null;
          state.consentFlowUserGeography = ev.consentFlowUserGeography || 'UNKNOWN';
          state.userAge = Number(ev.userAge) || 0;
          logger.info('MAS initialized', {
            sdkVersion: ev.sdkVersion,
            consentFlowUserGeography: state.consentFlowUserGeography
          });
          onConsentGeography(state.consentFlowUserGeography);
          refreshBannerVisibility();
        } else {
          state.initialized = false;
          state.lastInitError = {
            code: ev && ev.errorCode,
            message: (ev && ev.errorMessage) || 'Initialization failed'
          };
          logger.warn('MAS initialization failed', state.lastInitError);
        }
      });

      state.plugin.addListener('adLoaded', function (ev) {
        if (!ev) return;
        if (ev.adType === 'rewarded') state.rewardedLoaded = true;
        if (ev.adType === 'interstitial') state.interstitialLoaded = true;
        logger.info('Ad loaded', ev);
      });

      state.plugin.addListener('adFailedToLoad', function (ev) {
        if (!ev) return;
        if (ev.adType === 'rewarded') state.rewardedLoaded = false;
        if (ev.adType === 'interstitial') state.interstitialLoaded = false;
        logger.warn('Ad failed to load', ev);
      });

      state.plugin.addListener('adDisplayed', function (ev) {
        if (!ev) return;
        if (ev.adType === 'rewarded' || ev.adType === 'interstitial') {
          state.isAdOpen = true;
          onFullscreenChange(true);
        }
        logger.info('Ad displayed', ev);
      });

      state.plugin.addListener('adFailedToDisplay', function (ev) {
        logger.warn('Ad failed to display', ev);
        if (!ev) return;
        if (ev.adType === 'rewarded') {
          state.isAdOpen = false;
          state.rewardedLoaded = false;
          onFullscreenChange(false);
          settleActiveRewardAttempt(false, 'failed_to_display');
        } else if (ev.adType === 'interstitial') {
          state.isAdOpen = false;
          state.interstitialLoaded = false;
          onFullscreenChange(false);
          completePendingAfterInterstitial();
        }
      });

      state.plugin.addListener('rewardEarned', function (ev) {
        logger.info('Reward earned event', ev);
        handleRewardEarnedEvent(ev || {});
      });

      state.plugin.addListener('adDismissed', function (ev) {
        logger.info('Ad dismissed', ev);
        if (!ev) return;
        if (ev.adType === 'rewarded') {
          state.isAdOpen = false;
          state.rewardedLoaded = false;
          onFullscreenChange(false);
          var earned = Boolean(
            (ev && ev.rewardEarned) ||
            (state.activeAttempt && state.activeAttempt.earned)
          );
          if (earned && state.activeAttempt && !state.activeAttempt.earned) {
            // Only accept rewardEarned flag if backed by verified token from native event.
            if (ev.rewardToken && !state.grantedTokens[ev.rewardToken]) {
              state.activeAttempt.earned = true;
              state.activeAttempt.token = ev.rewardToken;
            }
          }
          settleActiveRewardAttempt(
            Boolean(state.activeAttempt && state.activeAttempt.earned),
            (state.activeAttempt && state.activeAttempt.earned) ? 'rewarded' : 'dismissed_early'
          );
        } else if (ev.adType === 'interstitial') {
          state.isAdOpen = false;
          state.interstitialLoaded = false;
          onFullscreenChange(false);
          completePendingAfterInterstitial();
        }
      });

      state.plugin.addListener('bannerHeightChanged', function (ev) {
        if (!ev) return;
        var vis = Boolean(ev.visible && !state.inGameplay && state.modalHiddenCount === 0);
        state.bannerVisible = vis;
        if (Number(ev.heightDp) > 0) {
          state.bannerHeightDp = Number(ev.heightDp);
        }
        onBannerUi(vis, state.bannerHeightDp);
      });
    }

    function handleRewardEarnedEvent(ev) {
      var attempt = state.activeAttempt;
      if (!attempt || attempt.settled) {
        logger.warn('Ignoring rewardEarned with no active attempt');
        return;
      }
      if (ev.attemptId && ev.attemptId !== attempt.id) {
        logger.warn('Ignoring stale rewardEarned attemptId mismatch');
        return;
      }
      var token = ev.rewardToken || ('attempt:' + attempt.id);
      if (state.grantedTokens[token]) {
        logger.warn('Duplicate reward token blocked');
        return;
      }

      state.grantedTokens[token] = true;
      attempt.token = token;
      attempt.earned = true;

      // Grant currency rewards immediately upon verified SDK reward callback
      // (continue resumes only after the fullscreen ad closes so the player doesn't crash behind the ad).
      if (attempt.type === 'gems' && !attempt.rewardGranted) {
        attempt.rewardGranted = true;
        grantGems(config.rewards.gemsAmount);
      } else if (attempt.type === 'fuel' && !attempt.rewardGranted) {
        attempt.rewardGranted = true;
        grantFuel(config.rewards.fuelAmount);
      }
    }

    function grantGems(amount) {
      var rewards = getRewards();
      if (rewards && typeof rewards.addGems === 'function') {
        rewards.addGems(amount);
        logger.info('Granted rewarded gems', { amount: amount });
      }
    }

    function grantFuel(amount) {
      var rewards = getRewards();
      if (rewards && typeof rewards.addFuel === 'function') {
        rewards.addFuel(amount);
        logger.info('Granted rewarded fuel', { amount: amount });
      }
    }

    function settleActiveRewardAttempt(rewarded, reason) {
      var attempt = state.activeAttempt;
      state.activeAttempt = null;
      state.rewardedBusy = false;
      if (!attempt || attempt.settled) return;
      attempt.settled = true;

      var actuallyRewarded = Boolean(rewarded && attempt.earned);

      if (actuallyRewarded && attempt.type === 'continue') {
        var currentCrash = getCrashId();
        if (attempt.crashId !== null && state.usedContinueCrashIds[attempt.crashId]) {
          actuallyRewarded = false;
          reason = 'continue_already_used';
        } else if (attempt.crashId !== null && currentCrash !== null && currentCrash !== attempt.crashId) {
          actuallyRewarded = false;
          reason = 'crash_state_changed';
        } else if (attempt.crashId !== null) {
          state.usedContinueCrashIds[attempt.crashId] = true;
        }
      }

      if (typeof attempt.callback === 'function') {
        try {
          attempt.callback({
            rewarded: actuallyRewarded,
            reason: reason || '',
            type: attempt.type,
            placement: attempt.placement,
            amount: attempt.type === 'gems' && actuallyRewarded
              ? config.rewards.gemsAmount
              : (attempt.type === 'fuel' && actuallyRewarded ? config.rewards.fuelAmount : 0)
          });
        } catch (err) {
          logger.warn('Reward callback threw', err);
        }
      }
    }

    function initialize(initOverrides) {
      if (state.initialized) return Promise.resolve(true);
      if (state.initializing) return state.initializing;

      var plugin = syncPlugin();
      if (!plugin) {
        logger.info('Browser/non-native environment: Yodo1 MAS running in safe offline/browser mode.');
        return Promise.resolve(false);
      }

      registerListenersOnce();

      var initOpts = {
        enableUserPrivacyDialog: config.privacy.enableUserPrivacyDialog,
        enableUMP: config.privacy.enableUMP
      };
      if (config.privacy.privacyPolicyUrl) initOpts.privacyPolicyUrl = config.privacy.privacyPolicyUrl;
      if (config.privacy.userAgreementUrl) initOpts.userAgreementUrl = config.privacy.userAgreementUrl;
      if (initOverrides && typeof initOverrides === 'object') {
        Object.keys(initOverrides).forEach(function (k) { initOpts[k] = initOverrides[k]; });
      }

      state.initializing = Promise.resolve()
        .then(function () { return plugin.initialize(initOpts); })
        .then(function (status) {
          state.initialized = Boolean(status && status.initialized);
          if (status) {
            state.consentFlowUserGeography = status.consentFlowUserGeography || state.consentFlowUserGeography;
            state.userAge = Number(status.userAge) || state.userAge;
            state.rewardedLoaded = Boolean(status.rewardedLoaded);
            state.interstitialLoaded = Boolean(status.interstitialLoaded);
          }
          onConsentGeography(state.consentFlowUserGeography);
          if (state.initialized) {
            refreshBannerVisibility();
          }
          return state.initialized;
        })
        .catch(function (err) {
          state.initialized = false;
          state.lastInitError = { message: (err && err.message) || String(err) };
          logger.warn('initialize() rejected', state.lastInitError);
          return false;
        })
        .then(function (ok) {
          state.initializing = null;
          return ok;
        });

      return state.initializing;
    }

    function refreshBannerVisibility() {
      var plugin = syncPlugin();
      var shouldShow = Boolean(
        config.banner.enabled &&
        state.bannerDesired &&
        !state.inGameplay &&
        state.modalHiddenCount === 0
      );

      if (!plugin) {
        onBannerUi(false, 0);
        return Promise.resolve(false);
      }

      if (shouldShow && state.initialized) {
        return Promise.resolve()
          .then(function () {
            return plugin.showBanner({
              placement: config.placements.banner,
              size: config.banner.size
            });
          })
          .then(function (res) {
            var shown = Boolean(res && res.shown);
            if (res && Number(res.heightDp) > 0) state.bannerHeightDp = Number(res.heightDp);
            return shown;
          })
          .catch(function (err) {
            logger.warn('showBanner error', err);
            return false;
          });
      }

      state.bannerVisible = false;
      onBannerUi(false, 0);
      return Promise.resolve()
        .then(function () { return plugin.hideBanner(); })
        .then(function () { return false; })
        .catch(function () { return false; });
    }

    function showBanner() {
      state.bannerDesired = true;
      return refreshBannerVisibility();
    }

    function hideBanner() {
      state.bannerDesired = false;
      return refreshBannerVisibility();
    }

    function setModalBlockingBanner(blocked) {
      if (blocked) state.modalHiddenCount += 1;
      else state.modalHiddenCount = Math.max(0, state.modalHiddenCount - 1);
      refreshBannerVisibility();
    }

    function showRewarded(type, callback) {
      var safeCb = typeof callback === 'function' ? callback : function () {};
      var placement = type === 'gems'
        ? config.placements.rewardedGems
        : type === 'continue'
          ? config.placements.rewardedContinue
          : type === 'fuel'
            ? config.placements.rewardedFuel
            : 'rewarded';

      var plugin = syncPlugin();
      if (!plugin) {
        safeCb({ rewarded: false, reason: 'not_native', type: type, placement: placement, amount: 0 });
        return Promise.resolve(false);
      }
      if (state.rewardedBusy || state.isAdOpen || state.activeAttempt) {
        safeCb({ rewarded: false, reason: 'ad_already_open', type: type, placement: placement, amount: 0 });
        return Promise.resolve(false);
      }

      var crashId = null;
      if (type === 'continue') {
        crashId = getCrashId();
        if (crashId !== null && state.usedContinueCrashIds[crashId]) {
          safeCb({ rewarded: false, reason: 'continue_already_used', type: type, placement: placement, amount: 0 });
          return Promise.resolve(false);
        }
      }

      state.rewardedBusy = true;
      var attemptId = String(++state.attemptSeq);
      state.activeAttempt = {
        id: attemptId,
        type: type,
        placement: placement,
        crashId: crashId,
        earned: false,
        rewardGranted: false,
        settled: false,
        token: null,
        callback: safeCb
      };

      return Promise.resolve()
        .then(function () {
          if (!state.initialized) return initialize();
          return true;
        })
        .then(function (ok) {
          if (!ok) {
            settleActiveRewardAttempt(false, 'not_initialized');
            return false;
          }
          var method = type === 'gems'
            ? 'showRewardedGems'
            : type === 'continue'
              ? 'showRewardedContinue'
              : 'showRewardedAd';
          return plugin[method]({ placement: placement, attemptId: attemptId });
        })
        .then(function (res) {
          if (res === false) return false;
          if (!res || !res.shown) {
            var reason = (res && res.reason) || 'not_loaded';
            settleActiveRewardAttempt(false, reason);
            return false;
          }
          if (res.rewardToken && state.activeAttempt) {
            state.activeAttempt.token = res.rewardToken;
          }
          return true;
        })
        .catch(function (err) {
          logger.warn('showRewarded error', err);
          settleActiveRewardAttempt(false, 'error');
          return false;
        });
    }

    function showRewardedGems(cb) {
      return showRewarded('gems', cb);
    }

    function showRewardedContinue(cb) {
      return showRewarded('continue', cb);
    }

    // Extensible hook for future Free Fuel rewarded ad (no visible UI button added).
    function showRewardedFuel(cb) {
      return showRewarded('fuel', cb);
    }

    function onRunEnded() {
      state.inGameplay = false;
      state.completedRuns += 1;
      if (config.interstitial.enabled &&
          state.completedRuns > 0 &&
          state.completedRuns % config.interstitial.frequencyCapRuns === 0) {
        state.interstitialPending = true;
      }
      logger.info('Run ended', {
        completedRuns: state.completedRuns,
        interstitialPending: state.interstitialPending
      });
    }

    function onGameStart() {
      state.inGameplay = true;
      return refreshBannerVisibility();
    }

    function onGameMenu() {
      state.inGameplay = false;
      state.bannerDesired = true;
      return refreshBannerVisibility();
    }

    function canShowPendingInterstitial() {
      if (!config.interstitial.enabled) return false;
      if (!state.interstitialPending) return false;
      if (!state.plugin || !state.initialized) return false;
      if (state.isAdOpen || state.rewardedBusy) return false;
      if (state.lastInterstitialAt > 0 &&
          now() - state.lastInterstitialAt < config.interstitial.minIntervalMs) {
        return false;
      }
      return true;
    }

    function completePendingAfterInterstitial() {
      if (state.interstitialSafetyTimer !== null) {
        clearTimer(state.interstitialSafetyTimer);
        state.interstitialSafetyTimer = null;
      }
      var fn = state.pendingAfterInterstitial;
      state.pendingAfterInterstitial = null;
      if (typeof fn === 'function') {
        try { fn(); } catch (err) { logger.warn('afterInterstitial callback error', err); }
      }
    }

    function showInterstitial(onDone) {
      var done = typeof onDone === 'function' ? onDone : function () {};
      var plugin = syncPlugin();
      if (!plugin || !state.initialized || state.isAdOpen || state.rewardedBusy) {
        done(false);
        return Promise.resolve(false);
      }

      return Promise.resolve()
        .then(function () { return plugin.isInterstitialLoaded(); })
        .then(function (check) {
          if (!check || !check.loaded) {
            plugin.loadInterstitial().catch(function () {});
            done(false);
            return false;
          }
          state.pendingAfterInterstitial = function () { done(true); };
          state.interstitialSafetyTimer = setTimer(function () {
            logger.warn('Interstitial dismiss safety timeout triggered.');
            state.isAdOpen = false;
            onFullscreenChange(false);
            completePendingAfterInterstitial();
          }, config.interstitial.safetyTimeoutMs);

          return plugin.showInterstitial({ placement: config.placements.interstitial });
        })
        .then(function (res) {
          if (res === false) return false;
          if (!res || !res.shown) {
            if (state.interstitialSafetyTimer !== null) {
              clearTimer(state.interstitialSafetyTimer);
              state.interstitialSafetyTimer = null;
            }
            state.pendingAfterInterstitial = null;
            done(false);
            return false;
          }
          state.lastInterstitialAt = now();
          return true;
        })
        .catch(function (err) {
          logger.warn('showInterstitial error', err);
          if (state.interstitialSafetyTimer !== null) {
            clearTimer(state.interstitialSafetyTimer);
            state.interstitialSafetyTimer = null;
          }
          state.pendingAfterInterstitial = null;
          done(false);
          return false;
        });
    }

    /**
     * Call when the user dismisses the crash/results overlay (#over) to start a new run.
     * Shows an interstitial strictly AFTER #over is dismissed if frequency cap + 90s interval
     * are satisfied and an interstitial is loaded; otherwise proceeds immediately.
     */
    function beforeNewRun(startFn) {
      var proceed = typeof startFn === 'function' ? startFn : function () {};
      if (!canShowPendingInterstitial()) {
        // Clear stale pending flag when interval blocked it on a cap-hit run.
        if (state.interstitialPending &&
            state.lastInterstitialAt > 0 &&
            now() - state.lastInterstitialAt < config.interstitial.minIntervalMs) {
          state.interstitialPending = false;
        }
        proceed();
        return Promise.resolve(false);
      }

      state.interstitialPending = false;
      return showInterstitial(function () {
        proceed();
      });
    }

    function maybeShowPendingInterstitial() {
      if (!canShowPendingInterstitial()) {
        return Promise.resolve(false);
      }
      state.interstitialPending = false;
      return showInterstitial();
    }

    function showPrivacySettings() {
      var plugin = syncPlugin();
      if (!plugin || typeof plugin.showUmpForExistingUser !== 'function') {
        return Promise.resolve({ ok: false, message: 'Unavailable in browser mode' });
      }
      return plugin.showUmpForExistingUser().catch(function (err) {
        logger.warn('showUmpForExistingUser error', err);
        return { ok: false, message: (err && err.message) || String(err) };
      });
    }

    function showDebugger() {
      var plugin = syncPlugin();
      if (!plugin || typeof plugin.showDebugger !== 'function') {
        return Promise.resolve({ ok: false });
      }
      return plugin.showDebugger().catch(function () { return { ok: false }; });
    }

    function isRewardedLoaded() {
      var plugin = syncPlugin();
      if (!plugin || !state.initialized) return Promise.resolve(false);
      return plugin.isRewardedLoaded()
        .then(function (r) { return Boolean(r && r.loaded); })
        .catch(function () { return false; });
    }

    function isInterstitialLoaded() {
      var plugin = syncPlugin();
      if (!plugin || !state.initialized) return Promise.resolve(false);
      return plugin.isInterstitialLoaded()
        .then(function (r) { return Boolean(r && r.loaded); })
        .catch(function () { return false; });
    }

    return {
      config: config,
      getState: function () { return state; },
      initialize: initialize,
      showBanner: showBanner,
      hideBanner: hideBanner,
      setModalBlockingBanner: setModalBlockingBanner,
      showRewardedAd: showRewarded,
      showRewardedGems: showRewardedGems,
      showRewardedContinue: showRewardedContinue,
      showRewardedFuel: showRewardedFuel,
      showInterstitial: showInterstitial,
      beforeNewRun: beforeNewRun,
      maybeShowPendingInterstitial: maybeShowPendingInterstitial,
      onRunEnded: onRunEnded,
      onGameStart: onGameStart,
      onGameMenu: onGameMenu,
      isRewardedLoaded: isRewardedLoaded,
      isInterstitialLoaded: isInterstitialLoaded,
      showPrivacySettings: showPrivacySettings,
      showDebugger: showDebugger
    };
  }

  function detectNativePlugin() {
    var cap = root.Capacitor;
    if (!cap) return null;
    var isNative = typeof cap.isNativePlatform === 'function'
      ? cap.isNativePlatform()
      : cap.platform === 'android' || cap.platform === 'ios';
    if (!isNative) return null;
    if (typeof cap.isPluginAvailable === 'function' && !cap.isPluginAvailable('Yodo1Mas')) {
      return null;
    }
    return (cap.Plugins && cap.Plugins.Yodo1Mas) ? cap.Plugins.Yodo1Mas : null;
  }

  function createLogger(enabled) {
    return {
      info: function () {
        if (enabled && typeof console !== 'undefined' && console.log) {
          console.log.apply(console, ['[VersorYodo1Mas]'].concat(Array.prototype.slice.call(arguments)));
        }
      },
      warn: function () {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn.apply(console, ['[VersorYodo1Mas]'].concat(Array.prototype.slice.call(arguments)));
        }
      }
    };
  }

  function defaultBannerUi(visible, heightDp) {
    if (typeof document === 'undefined') return;
    var slot = document.getElementById('menuAdSlot');
    var h = (Number(heightDp) || DEFAULT_CONFIG.banner.defaultHeightDp) + 'px';
    if (document.body) {
      document.body.classList.toggle('yodo1-banner-visible', Boolean(visible));
      if (visible) {
        document.body.style.setProperty('--yodo1-banner-height', h);
      }
    }
    if (slot) {
      slot.classList.toggle('yodo1-active', Boolean(visible));
    }
  }

  function defaultConsentGeographyUi(geography) {
    if (typeof document === 'undefined') return;
    var row = document.getElementById('privacyChoicesRow');
    if (row) {
      row.style.display = geography === 'GDPR' ? 'flex' : 'none';
    }
  }

  function defaultFullscreenAudio(isOpen) {
    if (typeof document === 'undefined') return;
    var audio = root.VersorAudio;
    if (!audio) return;
    if (isOpen && typeof audio.pauseForAd === 'function') {
      audio.pauseForAd();
    } else if (!isOpen && typeof audio.resumeAfterAd === 'function') {
      audio.resumeAfterAd();
    }
  }

  // Export factory for Node unit tests
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_CONFIG: DEFAULT_CONFIG,
      createAdController: createAdController
    };
  }

  // Browser / WebView singleton wiring
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var controller = createAdController({});
    window.VersorAds = controller;

    // Backward-compatible continue callback interface expected by #watchAd in www/index.html
    window.showRewardedContinueAd = function (callback) {
      return controller.showRewardedContinue(callback);
    };

    window.addEventListener('rr:game-start', function () {
      controller.onGameStart();
    });
    window.addEventListener('rr:game-menu', function () {
      controller.onGameMenu();
    });
    window.addEventListener('rr:run-ended', function () {
      controller.onRunEnded();
    });

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        controller.initialize();
      });
    } else {
      controller.initialize();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
