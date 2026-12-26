/**
 * VERSOR — Google AdMob Integration Module (Capacitor / @capacitor-community/admob v7.2.0)
 *
 * Safe on both native Android (Capacitor WebView) and standard web browsers.
 * Uses Google's official TEST ad unit IDs by default. Do NOT switch useTestAds to false
 * until production approval, UMP consent setup, and Play Data Safety review are complete.
 */
(function () {
  'use strict';

  /* =========================================================================
     1. CONFIGURATION (single source of truth)
     ========================================================================= */
  const AD_CONFIG = {
    // Keep true during development/testing. Switch to false only after approval.
    useTestAds: true,

    appId: 'ca-app-pub-6712734803013996~4636816096',

    units: {
      test: {
        banner: 'ca-app-pub-3940256099942544/9214589741',
        interstitial: 'ca-app-pub-3940256099942544/1033173712',
        rewarded: 'ca-app-pub-3940256099942544/5224354917'
      },
      live: {
        banner: 'ca-app-pub-6712734803013996/9880814580',
        interstitial: 'ca-app-pub-6712734803013996/4349644123',
        rewarded: 'ca-app-pub-6712734803013996/7801446152'
      }
    },

    banner: {
      enabled: true,
      // Respect bottom safe area; matches #menuAdSlot 50px slot.
      margin: 0,
      position: 'BOTTOM_CENTER',
      adSize: 'ADAPTIVE_BANNER'
    },

    interstitial: {
      enabled: true,
      // Show at most once every N completed runs (conservative default: 3)
      frequencyCapRuns: 3,
      // Minimum time between interstitial impressions (90 seconds)
      minIntervalMs: 90000
    },

    rewards: {
      // TODO: Confirm final Free Gems reward quantity with Tapwit Labs
      gemsAmount: 10,
      // Reserved for future Free Fuel rewarded ad button
      fuelAmount: 1
    }
  };

  /* Exact event string values from @capacitor-community/admob v7.2.0 */
  const RewardEvents = {
    Loaded: 'onRewardedVideoAdLoaded',
    FailedToLoad: 'onRewardedVideoAdFailedToLoad',
    Showed: 'onRewardedVideoAdShowed',
    FailedToShow: 'onRewardedVideoAdFailedToShow',
    Dismissed: 'onRewardedVideoAdDismissed',
    Rewarded: 'onRewardedVideoAdReward'
  };

  const InterstitialEvents = {
    Loaded: 'interstitialAdLoaded',
    FailedToLoad: 'interstitialAdFailedToLoad',
    Showed: 'interstitialAdShowed',
    FailedToShow: 'interstitialAdFailedToShow',
    Dismissed: 'interstitialAdDismissed'
  };

  const BannerEvents = {
    Loaded: 'bannerAdLoaded',
    FailedToLoad: 'bannerAdFailedToLoad',
    SizeChanged: 'bannerAdSizeChanged'
  };

  /* =========================================================================
     2. INTERNAL STATE
     ========================================================================= */
  const state = {
    initialized: false,
    initializing: null,
    listenersRegistered: false,
    canRequestAds: false,
    isNative: false,
    plugin: null,

    // Screen / lifecycle state
    inGameplay: false,
    bannerVisible: false,

    // Ad open/busy lock (prevents overlapping interstitial/rewarded ads)
    isAdOpen: false,

    // Interstitial tracking
    interstitialReady: false,
    interstitialLoading: false,
    completedRuns: 0,
    lastInterstitialAt: 0,

    // Rewarded tracking
    rewardedReady: false,
    rewardedLoading: false,
    pendingReward: null // { id, type, rewarded, settled, callback }
  };

  let rewardSeq = 0;

  function activeUnits() {
    return AD_CONFIG.useTestAds ? AD_CONFIG.units.test : AD_CONFIG.units.live;
  }

  function detectNativeAdMob() {
    const cap = window.Capacitor;
    if (!cap) return { isNative: false, plugin: null };
    const isNative = typeof cap.isNativePlatform === 'function'
      ? cap.isNativePlatform()
      : cap.platform === 'android' || cap.platform === 'ios';
    const plugin = cap.Plugins && cap.Plugins.AdMob ? cap.Plugins.AdMob : null;
    return { isNative: Boolean(isNative && plugin), plugin };
  }

  function log() {
    // Keep console output tidy in production while still aiding debugging with test ads.
    if (AD_CONFIG.useTestAds && typeof console !== 'undefined' && console.log) {
      console.log.apply(console, ['[VersorAdMob]'].concat(Array.prototype.slice.call(arguments)));
    }
  }

  function warn() {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn.apply(console, ['[VersorAdMob]'].concat(Array.prototype.slice.call(arguments)));
    }
  }

  /* =========================================================================
     3. INITIALIZATION & UMP CONSENT
     ========================================================================= */
  async function initialize() {
    if (state.initialized && state.canRequestAds) return true;
    if (state.initializing) return state.initializing;

    const detected = detectNativeAdMob();
    state.isNative = detected.isNative;
    state.plugin = detected.plugin;

    if (!state.isNative || !state.plugin) {
      log('Non-native environment detected; AdMob running in safe browser mode.');
      return false;
    }

    state.initializing = (async () => {
      try {
        registerListenersOnce();

        await state.plugin.initialize({
          initializeForTesting: AD_CONFIG.useTestAds
        });
        state.initialized = true;

        // UMP Consent check — never request ads before consent check completes.
        await runConsentFlow();

        if (!state.canRequestAds) {
          log('Consent does not permit ad requests yet.');
          return false;
        }

        // Preload rewarded and interstitial ads now that consent is resolved.
        preloadRewarded();
        preloadInterstitial();

        // Show banner only if currently on a menu/shop screen.
        if (!state.inGameplay) {
          showBanner();
        }
        return true;
      } catch (err) {
        warn('AdMob initialization failed:', err);
        return false;
      } finally {
        state.initializing = null;
      }
    })();

    return state.initializing;
  }

  async function runConsentFlow() {
    if (!state.plugin) {
      state.canRequestAds = false;
      return;
    }
    try {
      const consentInfo = await state.plugin.requestConsentInfo();
      if (consentInfo && consentInfo.isConsentFormAvailable && consentInfo.status === 'REQUIRED') {
        const formResult = await state.plugin.showConsentForm();
        state.canRequestAds = Boolean(
          formResult && typeof formResult.canRequestAds === 'boolean'
            ? formResult.canRequestAds
            : formResult && (formResult.status === 'OBTAINED' || formResult.status === 'NOT_REQUIRED')
        );
      } else {
        state.canRequestAds = Boolean(
          consentInfo && typeof consentInfo.canRequestAds === 'boolean'
            ? consentInfo.canRequestAds
            : consentInfo && (consentInfo.status === 'OBTAINED' || consentInfo.status === 'NOT_REQUIRED')
        );
      }
      log('UMP consent resolved. canRequestAds =', state.canRequestAds);
    } catch (err) {
      // Do not request ads if consent resolution fails unexpectedly.
      warn('UMP consent flow failed:', err);
      state.canRequestAds = false;
    }
  }

  /* =========================================================================
     4. EVENT LISTENERS (registered exactly once)
     ========================================================================= */
  function registerListenersOnce() {
    if (state.listenersRegistered || !state.plugin || typeof state.plugin.addListener !== 'function') {
      return;
    }
    state.listenersRegistered = true;

    // --- Rewarded ---
    state.plugin.addListener(RewardEvents.Loaded, () => {
      state.rewardedReady = true;
      state.rewardedLoading = false;
      log('Rewarded ad loaded.');
    });

    state.plugin.addListener(RewardEvents.FailedToLoad, (err) => {
      state.rewardedReady = false;
      state.rewardedLoading = false;
      warn('Rewarded ad failed to load:', err);
    });

    state.plugin.addListener(RewardEvents.Showed, () => {
      state.isAdOpen = true;
    });

    state.plugin.addListener(RewardEvents.FailedToShow, (err) => {
      state.isAdOpen = false;
      state.rewardedReady = false;
      warn('Rewarded ad failed to show:', err);
      settlePendingReward(false, 'failed_to_show');
      preloadRewarded();
    });

    // ONLY grant reward when the official Rewarded event fires.
    state.plugin.addListener(RewardEvents.Rewarded, (rewardItem) => {
      if (state.pendingReward && !state.pendingReward.rewarded) {
        state.pendingReward.rewarded = true;
        state.pendingReward.rewardItem = rewardItem || null;
        log('Reward earned for:', state.pendingReward.type);
      }
    });

    state.plugin.addListener(RewardEvents.Dismissed, () => {
      state.isAdOpen = false;
      state.rewardedReady = false;
      const earned = Boolean(state.pendingReward && state.pendingReward.rewarded);
      settlePendingReward(earned, earned ? 'rewarded' : 'dismissed_early');
      preloadRewarded();
    });

    // --- Interstitial ---
    state.plugin.addListener(InterstitialEvents.Loaded, () => {
      state.interstitialReady = true;
      state.interstitialLoading = false;
      log('Interstitial ad loaded.');
    });

    state.plugin.addListener(InterstitialEvents.FailedToLoad, (err) => {
      state.interstitialReady = false;
      state.interstitialLoading = false;
      warn('Interstitial ad failed to load:', err);
    });

    state.plugin.addListener(InterstitialEvents.Showed, () => {
      state.isAdOpen = true;
      state.lastInterstitialAt = Date.now();
    });

    state.plugin.addListener(InterstitialEvents.FailedToShow, (err) => {
      state.isAdOpen = false;
      state.interstitialReady = false;
      warn('Interstitial ad failed to show:', err);
      preloadInterstitial();
    });

    state.plugin.addListener(InterstitialEvents.Dismissed, () => {
      state.isAdOpen = false;
      state.interstitialReady = false;
      preloadInterstitial();
    });

    // --- Banner ---
    state.plugin.addListener(BannerEvents.Loaded, () => {
      state.bannerVisible = true;
      const slot = document.getElementById('menuAdSlot');
      if (slot) slot.classList.add('admob-active');
    });

    state.plugin.addListener(BannerEvents.FailedToLoad, (err) => {
      warn('Banner ad failed to load:', err);
    });
  }

  /* =========================================================================
     5. REWARDED ADS (unified for Continue, Free Gems, and future Free Fuel)
     ========================================================================= */
  async function preloadRewarded() {
    if (!state.isNative || !state.canRequestAds || state.rewardedLoading || state.rewardedReady) {
      return;
    }
    state.rewardedLoading = true;
    try {
      await state.plugin.prepareRewardVideoAd({
        adId: activeUnits().rewarded,
        isTesting: AD_CONFIG.useTestAds
      });
      state.rewardedReady = true;
    } catch (err) {
      state.rewardedReady = false;
      warn('prepareRewardVideoAd error:', err);
    } finally {
      state.rewardedLoading = false;
    }
  }

  function settlePendingReward(rewarded, reason) {
    const req = state.pendingReward;
    if (!req || req.settled) return;
    req.settled = true;
    state.pendingReward = null;

    if (typeof req.callback === 'function') {
      try {
        req.callback({ rewarded: Boolean(rewarded), reason: reason || '', type: req.type });
      } catch (err) {
        warn('Reward callback error:', err);
      }
    }
  }

  async function showRewardedAd(type, callback) {
    const safeCb = typeof callback === 'function' ? callback : function () {};

    if (!state.isNative || !state.plugin) {
      safeCb({ rewarded: false, reason: 'not_native', type });
      return false;
    }

    if (state.isAdOpen || state.pendingReward) {
      safeCb({ rewarded: false, reason: 'ad_already_open', type });
      return false;
    }

    if (!state.initialized || !state.canRequestAds) {
      const ok = await initialize();
      if (!ok) {
        safeCb({ rewarded: false, reason: 'not_initialized_or_no_consent', type });
        return false;
      }
    }

    if (!state.rewardedReady) {
      await preloadRewarded();
      if (!state.rewardedReady) {
        safeCb({ rewarded: false, reason: 'not_ready', type });
        return false;
      }
    }

    state.pendingReward = {
      id: ++rewardSeq,
      type: type,
      rewarded: false,
      rewardItem: null,
      settled: false,
      callback: safeCb
    };

    try {
      state.isAdOpen = true;
      await state.plugin.showRewardVideoAd();
      return true;
    } catch (err) {
      state.isAdOpen = false;
      state.rewardedReady = false;
      warn('showRewardVideoAd error:', err);
      settlePendingReward(false, 'show_error');
      preloadRewarded();
      return false;
    }
  }

  function grantGemsReward(amount) {
    const qty = Math.max(0, Number(amount) || 0);
    if (qty <= 0) return;
    if (window.VersorRewards && typeof window.VersorRewards.addGems === 'function') {
      window.VersorRewards.addGems(qty);
    }
  }

  function grantFuelReward(amount) {
    const qty = Math.max(0, Number(amount) || 0);
    if (qty <= 0) return;
    if (window.VersorRewards && typeof window.VersorRewards.addFuel === 'function') {
      window.VersorRewards.addFuel(qty);
    }
  }

  // Backward-compatible interface required by existing #watchAd handler in www/index.html
  window.showRewardedContinueAd = function (callback) {
    return showRewardedAd('continue', callback);
  };

  /* =========================================================================
     6. BANNER ADS (menu/shop only, hidden during active gameplay)
     ========================================================================= */
  async function showBanner() {
    if (!AD_CONFIG.banner.enabled || !state.isNative || !state.canRequestAds || state.inGameplay) {
      return;
    }
    if (state.bannerVisible) {
      try {
        await state.plugin.resumeBanner();
      } catch (err) {
        warn('resumeBanner error:', err);
      }
      return;
    }
    try {
      await state.plugin.showBanner({
        adId: activeUnits().banner,
        adSize: AD_CONFIG.banner.adSize,
        position: AD_CONFIG.banner.position,
        margin: AD_CONFIG.banner.margin,
        isTesting: AD_CONFIG.useTestAds
      });
      state.bannerVisible = true;
    } catch (err) {
      warn('showBanner error:', err);
    }
  }

  async function hideBanner() {
    if (!state.isNative || !state.plugin || !state.bannerVisible) {
      return;
    }
    try {
      await state.plugin.hideBanner();
    } catch (err) {
      warn('hideBanner error:', err);
    }
  }

  /* =========================================================================
     7. INTERSTITIAL ADS (between completed runs only, with frequency cap)
     ========================================================================= */
  async function preloadInterstitial() {
    if (!AD_CONFIG.interstitial.enabled || !state.isNative || !state.canRequestAds) {
      return;
    }
    if (state.interstitialLoading || state.interstitialReady) {
      return;
    }
    state.interstitialLoading = true;
    try {
      await state.plugin.prepareInterstitial({
        adId: activeUnits().interstitial,
        isTesting: AD_CONFIG.useTestAds
      });
      state.interstitialReady = true;
    } catch (err) {
      state.interstitialReady = false;
      warn('prepareInterstitial error:', err);
    } finally {
      state.interstitialLoading = false;
    }
  }

  async function maybeShowInterstitial() {
    if (!AD_CONFIG.interstitial.enabled || !state.isNative || !state.canRequestAds) {
      return false;
    }
    // Never show during active gameplay, on launch, or while another ad is open.
    if (state.inGameplay || state.isAdOpen || state.pendingReward) {
      return false;
    }
    if (state.completedRuns <= 0) {
      return false;
    }
    if (state.completedRuns % AD_CONFIG.interstitial.frequencyCapRuns !== 0) {
      return false;
    }
    if (Date.now() - state.lastInterstitialAt < AD_CONFIG.interstitial.minIntervalMs) {
      return false;
    }
    if (!state.interstitialReady) {
      preloadInterstitial();
      return false;
    }

    try {
      state.isAdOpen = true;
      await state.plugin.showInterstitial();
      return true;
    } catch (err) {
      state.isAdOpen = false;
      state.interstitialReady = false;
      warn('showInterstitial error:', err);
      preloadInterstitial();
      return false;
    }
  }

  /* =========================================================================
     8. LIFECYCLE BINDINGS (existing game custom events)
     ========================================================================= */
  window.addEventListener('rr:game-start', () => {
    state.inGameplay = true;
    hideBanner();
  });

  window.addEventListener('rr:game-menu', () => {
    state.inGameplay = false;
    showBanner();
  });

  window.addEventListener('rr:run-ended', () => {
    state.inGameplay = false;
    state.completedRuns += 1;
    // Slight delay so the crash overlay settles before checking interstitial cap.
    setTimeout(() => {
      maybeShowInterstitial();
    }, 600);
  });

  /* =========================================================================
     9. PUBLIC API
     ========================================================================= */
  window.VersorAdMob = {
    config: AD_CONFIG,
    init: initialize,
    showBanner: showBanner,
    hideBanner: hideBanner,
    preloadRewarded: preloadRewarded,
    preloadInterstitial: preloadInterstitial,
    maybeShowInterstitial: maybeShowInterstitial,
    showRewardedAd: showRewardedAd,
    showRewardedContinue: function (cb) {
      return showRewardedAd('continue', cb);
    },
    showRewardedGems: function (cb) {
      return showRewardedAd('gems', function (res) {
        if (res && res.rewarded) {
          grantGemsReward(AD_CONFIG.rewards.gemsAmount);
        }
        if (typeof cb === 'function') cb(res);
      });
    },
    // Ready for future Free Fuel button without duplicating ad logic.
    showRewardedFuel: function (cb) {
      return showRewardedAd('fuel', function (res) {
        if (res && res.rewarded) {
          grantFuelReward(AD_CONFIG.rewards.fuelAmount);
        }
        if (typeof cb === 'function') cb(res);
      });
    }
  };

  // Safe auto-init once the DOM is ready.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initialize();
    });
  } else {
    initialize();
  }
})();
