'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdController, DEFAULT_CONFIG } = require('../www/yodo1-mas.js');

function createMockPlugin() {
  const listeners = {};
  let rewardedLoaded = true;
  let interstitialLoaded = true;
  let showRewardedResult = { shown: true, rewardToken: 'tok-1' };
  let showInterstitialResult = { shown: true };
  const calls = {
    initialize: 0,
    showBanner: 0,
    hideBanner: 0,
    showRewardedGems: 0,
    showRewardedContinue: 0,
    showRewardedAd: 0,
    showInterstitial: 0,
    loadInterstitial: 0
  };

  const plugin = {
    calls,
    listeners,
    setRewardedLoaded(v) { rewardedLoaded = v; },
    setInterstitialLoaded(v) { interstitialLoaded = v; },
    setShowRewardedResult(v) { showRewardedResult = v; },
    setShowInterstitialResult(v) { showInterstitialResult = v; },
    emit(event, payload) {
      (listeners[event] || []).forEach(fn => fn(payload));
    },
    addListener(event, fn) {
      listeners[event] = listeners[event] || [];
      listeners[event].push(fn);
    },
    async initialize() {
      calls.initialize += 1;
      return {
        initialized: true,
        sdkVersion: '4.18.2',
        consentFlowUserGeography: 'GDPR',
        userAge: 18,
        rewardedLoaded,
        interstitialLoaded
      };
    },
    async showBanner() { calls.showBanner += 1; return { shown: true, heightDp: 50 }; },
    async hideBanner() { calls.hideBanner += 1; return { hidden: true }; },
    async isRewardedLoaded() { return { loaded: rewardedLoaded }; },
    async isInterstitialLoaded() { return { loaded: interstitialLoaded }; },
    async loadInterstitial() { calls.loadInterstitial += 1; return { loading: true }; },
    async showRewardedGems() { calls.showRewardedGems += 1; return showRewardedResult; },
    async showRewardedContinue() { calls.showRewardedContinue += 1; return showRewardedResult; },
    async showRewardedAd() { calls.showRewardedAd += 1; return showRewardedResult; },
    async showInterstitial() { calls.showInterstitial += 1; return showInterstitialResult; }
  };

  return plugin;
}

test('browser/offline mode initializes safely and never throws', async () => {
  let rewardedResult = null;
  let started = false;
  const ctrl = createAdController({
    getPlugin: () => null,
    onBannerUi: () => {},
    onConsentGeography: () => {},
    logger: { info() {}, warn() {} }
  });

  const ok = await ctrl.initialize();
  assert.equal(ok, false);
  await ctrl.showRewardedGems(r => { rewardedResult = r; });
  assert.equal(rewardedResult.rewarded, false);
  assert.equal(rewardedResult.reason, 'not_native');
  await ctrl.beforeNewRun(() => { started = true; });
  assert.equal(started, true);
});

test('rewarded gems grants exactly 25 gems once even if rewardEarned fires twice', async () => {
  const plugin = createMockPlugin();
  let gems = 0;
  let callbackCount = 0;
  let lastResult = null;

  const ctrl = createAdController({
    getPlugin: () => plugin,
    getRewards: () => ({ addGems: n => { gems += n; }, addFuel: () => {} }),
    onBannerUi: () => {},
    onConsentGeography: () => {},
    logger: { info() {}, warn() {} }
  });

  await ctrl.initialize();
  await ctrl.showRewardedGems(res => {
    callbackCount += 1;
    lastResult = res;
  });

  const attemptId = ctrl.getState().activeAttempt.id;
  plugin.emit('rewardEarned', { adType: 'rewarded', placement: 'free_gems', attemptId, rewardToken: 'tok-1' });
  plugin.emit('rewardEarned', { adType: 'rewarded', placement: 'free_gems', attemptId, rewardToken: 'tok-1' });
  plugin.emit('adDismissed', { adType: 'rewarded', placement: 'free_gems', attemptId, rewardToken: 'tok-1', rewardEarned: true });

  assert.equal(gems, 25);
  assert.equal(callbackCount, 1);
  assert.equal(lastResult.rewarded, true);
  assert.equal(lastResult.amount, 25);
});

test('rewarded gems rejects double-press while ad is loading/open', async () => {
  const plugin = createMockPlugin();
  let secondResult = null;

  const ctrl = createAdController({
    getPlugin: () => plugin,
    getRewards: () => ({ addGems: () => {}, addFuel: () => {} }),
    onBannerUi: () => {},
    onConsentGeography: () => {},
    logger: { info() {}, warn() {} }
  });

  await ctrl.initialize();
  await ctrl.showRewardedGems(() => {});
  await ctrl.showRewardedGems(res => { secondResult = res; });

  assert.equal(plugin.calls.showRewardedGems, 1);
  assert.equal(secondResult.rewarded, false);
  assert.equal(secondResult.reason, 'ad_already_open');
});

test('rewarded continue does NOT grant on early dismiss and allows retry, then locks per crash', async () => {
  const plugin = createMockPlugin();
  let crashId = 'crash-101';
  const results = [];

  const ctrl = createAdController({
    getPlugin: () => plugin,
    getCrashId: () => crashId,
    onBannerUi: () => {},
    onConsentGeography: () => {},
    logger: { info() {}, warn() {} }
  });

  await ctrl.initialize();

  // Attempt 1: closed early without reward
  await ctrl.showRewardedContinue(res => results.push(res));
  plugin.emit('adDismissed', { adType: 'rewarded', placement: 'continue_run', rewardEarned: false });
  assert.equal(results[0].rewarded, false);
  assert.equal(results[0].reason, 'dismissed_early');

  // Attempt 2: watched completely -> reward earned + dismissed
  plugin.setShowRewardedResult({ shown: true, rewardToken: 'tok-2' });
  await ctrl.showRewardedContinue(res => results.push(res));
  const id2 = ctrl.getState().activeAttempt.id;
  plugin.emit('rewardEarned', { adType: 'rewarded', placement: 'continue_run', attemptId: id2, rewardToken: 'tok-2' });
  plugin.emit('adDismissed', { adType: 'rewarded', placement: 'continue_run', attemptId: id2, rewardToken: 'tok-2', rewardEarned: true });
  assert.equal(results[1].rewarded, true);

  // Attempt 3: same crash cannot receive a second continuation
  plugin.setShowRewardedResult({ shown: true, rewardToken: 'tok-3' });
  await ctrl.showRewardedContinue(res => results.push(res));
  assert.equal(results[2].rewarded, false);
  assert.equal(results[2].reason, 'continue_already_used');

  // New crash allows continuation again
  crashId = 'crash-102';
  plugin.setShowRewardedResult({ shown: true, rewardToken: 'tok-4' });
  await ctrl.showRewardedContinue(res => results.push(res));
  const id4 = ctrl.getState().activeAttempt.id;
  plugin.emit('rewardEarned', { adType: 'rewarded', placement: 'continue_run', attemptId: id4, rewardToken: 'tok-4' });
  plugin.emit('adDismissed', { adType: 'rewarded', placement: 'continue_run', attemptId: id4, rewardToken: 'tok-4', rewardEarned: true });
  assert.equal(results[3].rewarded, true);
});

test('interstitial obeys 5-run cap, 90s interval, and displays only after crash dismissal', async () => {
  const plugin = createMockPlugin();
  let clock = 100000;
  let starts = 0;

  const ctrl = createAdController({
    getPlugin: () => plugin,
    now: () => clock,
    onBannerUi: () => {},
    onConsentGeography: () => {},
    logger: { info() {}, warn() {} }
  });

  await ctrl.initialize();

  // Runs 1..4: no interstitial
  for (let i = 1; i <= 4; i++) {
    ctrl.onRunEnded();
    assert.equal(plugin.calls.showInterstitial, 0);
    await ctrl.beforeNewRun(() => { starts += 1; });
    assert.equal(plugin.calls.showInterstitial, 0);
  }
  assert.equal(starts, 4);

  // Run 5: marked pending, NOT shown during crash screen
  ctrl.onRunEnded();
  assert.equal(plugin.calls.showInterstitial, 0);

  // Shown only when dismissing crash screen via beforeNewRun()
  await ctrl.beforeNewRun(() => { starts += 1; });
  assert.equal(plugin.calls.showInterstitial, 1);
  // Game must not start until interstitial closes
  assert.equal(starts, 4);
  plugin.emit('adDismissed', { adType: 'interstitial', placement: 'run_complete' });
  assert.equal(starts, 5);

  // Runs 6..10 within 30s (< 90s): skipped
  clock += 30000;
  for (let i = 6; i <= 10; i++) {
    ctrl.onRunEnded();
    await ctrl.beforeNewRun(() => { starts += 1; });
  }
  assert.equal(plugin.calls.showInterstitial, 1);

  // Runs 11..15 after 95s (>= 90s): shown again
  clock += 65000;
  for (let i = 11; i <= 15; i++) {
    ctrl.onRunEnded();
    await ctrl.beforeNewRun(() => { starts += 1; });
    if (i === 15) {
      plugin.emit('adDismissed', { adType: 'interstitial', placement: 'run_complete' });
    }
  }
  assert.equal(plugin.calls.showInterstitial, 2);
});

test('interstitial load/show failure never blocks gameplay', async () => {
  const plugin = createMockPlugin();
  let starts = 0;

  const ctrl = createAdController({
    getPlugin: () => plugin,
    onBannerUi: () => {},
    onConsentGeography: () => {},
    logger: { info() {}, warn() {} }
  });

  await ctrl.initialize();
  plugin.setInterstitialLoaded(false);
  for (let i = 1; i <= 5; i++) ctrl.onRunEnded();

  await ctrl.beforeNewRun(() => { starts += 1; });
  assert.equal(plugin.calls.showInterstitial, 0);
  assert.equal(plugin.calls.loadInterstitial, 1);
  assert.equal(starts, 1);
});

test('banner hides during gameplay and restores on menu', async () => {
  const plugin = createMockPlugin();
  const uiEvents = [];
  const ctrl = createAdController({
    getPlugin: () => plugin,
    onBannerUi: (visible, heightDp) => uiEvents.push({ visible, heightDp }),
    onConsentGeography: () => {},
    logger: { info() {}, warn() {} }
  });

  await ctrl.initialize();
  const initialShows = plugin.calls.showBanner;
  assert.ok(initialShows >= 1);

  await ctrl.onGameStart();
  assert.ok(plugin.calls.hideBanner >= 1);
  assert.equal(uiEvents[uiEvents.length - 1].visible, false);

  await ctrl.onGameMenu();
  assert.ok(plugin.calls.showBanner > initialShows);
});

test('fuel reward is wired on the unified rewarded pipeline', async () => {
  const plugin = createMockPlugin();
  let fuel = 0;
  const ctrl = createAdController({
    getPlugin: () => plugin,
    getRewards: () => ({ addGems: () => {}, addFuel: n => { fuel += n; } }),
    onBannerUi: () => {},
    onConsentGeography: () => {},
    logger: { info() {}, warn() {} }
  });

  await ctrl.initialize();
  await ctrl.showRewardedFuel(() => {});
  const attemptId = ctrl.getState().activeAttempt.id;
  plugin.emit('rewardEarned', { adType: 'rewarded', placement: 'free_fuel', attemptId, rewardToken: 'tok-fuel' });
  plugin.emit('adDismissed', { adType: 'rewarded', placement: 'free_fuel', attemptId, rewardToken: 'tok-fuel', rewardEarned: true });

  assert.equal(fuel, DEFAULT_CONFIG.rewards.fuelAmount);
});
