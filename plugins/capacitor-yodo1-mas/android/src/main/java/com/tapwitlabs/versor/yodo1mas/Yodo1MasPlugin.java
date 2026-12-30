package com.tapwitlabs.versor.yodo1mas;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import com.yodo1.mas.Yodo1Mas;
import com.yodo1.mas.Yodo1MasSdkConfiguration;
import com.yodo1.mas.banner.Yodo1MasBannerAdListener;
import com.yodo1.mas.banner.Yodo1MasBannerAdSize;
import com.yodo1.mas.banner.Yodo1MasBannerAdView;
import com.yodo1.mas.error.Yodo1MasError;
import com.yodo1.mas.helper.model.Yodo1MasAdBuildConfig;
import com.yodo1.mas.interstitial.Yodo1MasInterstitialAd;
import com.yodo1.mas.interstitial.Yodo1MasInterstitialAdListener;
import com.yodo1.mas.privacy.ump.OnUmpCompletedListener;
import com.yodo1.mas.privacy.ump.Yodo1MasUmpError;
import com.yodo1.mas.reward.Yodo1MasRewardAd;
import com.yodo1.mas.reward.Yodo1MasRewardAdListener;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@CapacitorPlugin(name = "Yodo1Mas")
public class Yodo1MasPlugin extends Plugin {

    private static final String TAG = "VersorYodo1Mas";
    private static final int DEFAULT_BANNER_HEIGHT_DP = 50;
    private static final int MAX_RETRY_EXPONENT = 5;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final List<PluginCall> pendingInitCalls = new ArrayList<>();

    private boolean listenersRegistered = false;
    private boolean initializing = false;
    private boolean initialized = false;
    private int lastInitErrorCode = 0;
    private String lastInitErrorMessage = "";

    private boolean privacyConfigured = false;
    private boolean adOpen = false;

    // Rewarded state
    private int rewardedRetryAttempt = 0;
    private String activeRewardPlacement = "";
    private String activeRewardAttemptId = "";
    private String activeRewardToken = "";
    private boolean activeRewardEarned = false;

    // Interstitial state
    private int interstitialRetryAttempt = 0;
    private String activeInterstitialPlacement = "";

    // Banner state
    private FrameLayout bannerContainer = null;
    private Yodo1MasBannerAdView bannerAdView = null;
    private boolean bannerLoaded = false;
    private boolean bannerRequestedVisible = false;
    private boolean bannerLoading = false;
    private int currentBannerHeightDp = DEFAULT_BANNER_HEIGHT_DP;
    private String activeBannerPlacement = "menu_banner";
    private Yodo1MasBannerAdSize activeBannerSize = Yodo1MasBannerAdSize.Banner;

    @Override
    public void load() {
        super.load();
        Log.i(TAG, "Plugin loaded (Yodo1 MAS SDK " + safeSdkVersion() + ")");
        registerAdListenersOnce();
    }

    @PluginMethod
    public void initialize(PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            call.reject("Android activity unavailable for Yodo1 MAS initialization.");
            return;
        }

        mainHandler.post(() -> {
            if (initialized) {
                call.resolve(buildStatusObject());
                return;
            }

            pendingInitCalls.add(call);
            if (initializing) {
                Log.d(TAG, "Initialization already in progress; waiting for result.");
                return;
            }

            String appKey = resolveAppKey(activity, call);
            if (appKey == null || appKey.trim().isEmpty()) {
                lastInitErrorCode = Yodo1MasError.CODE_APP_ID_ILLEGAL;
                lastInitErrorMessage = "Missing Yodo1 MAS App Key (yodo1_mas_app_key).";
                Log.e(TAG, lastInitErrorMessage);
                emitInitEvent(false, lastInitErrorCode, lastInitErrorMessage);
                drainPendingInitCalls();
                return;
            }

            registerAdListenersOnce();

            // Per Yodo1 docs: set autoDelayIfLoadFail before SDK init to avoid ANRs.
            try {
                Yodo1MasRewardAd.getInstance().autoDelayIfLoadFail = true;
                Yodo1MasInterstitialAd.getInstance().autoDelayIfLoadFail = true;
            } catch (Throwable t) {
                Log.w(TAG, "Could not set autoDelayIfLoadFail before init: " + t.getMessage());
            }

            configureAdBuildConfig(activity, call);

            initializing = true;
            lastInitErrorCode = 0;
            lastInitErrorMessage = "";
            Log.i(TAG, "Initializing Yodo1 MAS SDK...");

            try {
                Yodo1Mas.getInstance().initMas(activity, appKey.trim(), new Yodo1Mas.InitListener() {
                    @Override
                    public void onMasInitSuccessful() {
                        handleInitSuccess("onMasInitSuccessful()");
                    }

                    @Override
                    public void onMasInitSuccessful(@NonNull Yodo1MasSdkConfiguration config) {
                        handleInitSuccess("onMasInitSuccessful(config) geography=" + safeGeography());
                    }

                    @Override
                    public void onMasInitFailed(@NonNull Yodo1MasError error) {
                        mainHandler.post(() -> {
                            initializing = false;
                            initialized = false;
                            lastInitErrorCode = error != null ? error.getCode() : Yodo1MasError.CODE_UNKNOWN;
                            lastInitErrorMessage = error != null && error.getMessage() != null
                                ? error.getMessage()
                                : "Unknown Yodo1 MAS initialization error";
                            Log.e(TAG, "MAS init failed (" + lastInitErrorCode + "): " + lastInitErrorMessage);
                            emitInitEvent(false, lastInitErrorCode, lastInitErrorMessage);
                            drainPendingInitCalls();
                        });
                    }
                });
            } catch (Throwable t) {
                initializing = false;
                initialized = false;
                lastInitErrorCode = Yodo1MasError.CODE_UNKNOWN;
                lastInitErrorMessage = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
                Log.e(TAG, "Exception while initializing Yodo1 MAS: " + lastInitErrorMessage);
                emitInitEvent(false, lastInitErrorCode, lastInitErrorMessage);
                drainPendingInitCalls();
            }
        });
    }

    private void handleInitSuccess(String source) {
        mainHandler.post(() -> {
            if (initialized) {
                // SDK can invoke both overloads of onMasInitSuccessful.
                return;
            }
            initializing = false;
            initialized = true;
            lastInitErrorCode = 0;
            lastInitErrorMessage = "";
            Log.i(TAG, "MAS init succeeded via " + source);

            emitInitEvent(true, 0, null);
            drainPendingInitCalls();

            // Preload fullscreen formats once initialization succeeds.
            loadRewardedInternal();
            loadInterstitialInternal();

            // If JS requested banner visibility before init completed, show it now.
            if (bannerRequestedVisible) {
                showBannerInternal();
            }
        });
    }

    private void drainPendingInitCalls() {
        List<PluginCall> calls = new ArrayList<>(pendingInitCalls);
        pendingInitCalls.clear();
        JSObject status = buildStatusObject();
        for (PluginCall c : calls) {
            c.resolve(status);
        }
    }

    private void configureAdBuildConfig(Activity activity, PluginCall call) {
        try {
            boolean enablePrivacyDialog = call.getBoolean(
                "enableUserPrivacyDialog",
                getConfig().getBoolean("enableUserPrivacyDialog", getBoolResource(activity, "yodo1_enable_privacy_dialog", true))
            );
            boolean enableUmp = call.getBoolean(
                "enableUMP",
                getConfig().getBoolean("enableUMP", true)
            );
            String privacyUrl = call.getString(
                "privacyPolicyUrl",
                getConfig().getString("privacyPolicyUrl", getStringResource(activity, "yodo1_privacy_policy_url"))
            );
            String agreementUrl = call.getString(
                "userAgreementUrl",
                getConfig().getString("userAgreementUrl", getStringResource(activity, "yodo1_user_agreement_url"))
            );

            Yodo1MasAdBuildConfig.Builder builder = new Yodo1MasAdBuildConfig.Builder()
                .enableUserPrivacyDialog(enablePrivacyDialog)
                .enableUserMessageingPlatform(
                    enableUmp
                        ? Yodo1MasAdBuildConfig.UMPState.ENABLE
                        : Yodo1MasAdBuildConfig.UMPState.DISABLE
                );

            if (privacyUrl != null && !privacyUrl.trim().isEmpty()) {
                builder.privacyPolicyUrl(privacyUrl.trim());
            }
            if (agreementUrl != null && !agreementUrl.trim().isEmpty()) {
                builder.userAgreementUrl(agreementUrl.trim());
            }

            Yodo1Mas.getInstance().setAdBuildConfig(builder.build());
            Log.i(TAG, "Configured AdBuildConfig: privacyDialog=" + enablePrivacyDialog + ", ump=" + enableUmp);
        } catch (Throwable t) {
            Log.w(TAG, "Failed to apply Yodo1MasAdBuildConfig: " + t.getMessage());
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void setPrivacySettings(PluginCall call) {
        try {
            Boolean gdpr = call.getBoolean("gdpr");
            Boolean coppa = call.getBoolean("coppa");
            Boolean ccpa = call.getBoolean("ccpa");
            Boolean personalized = call.getBoolean("personalized");

            if (gdpr != null) {
                Yodo1Mas.getInstance().setGDPR(gdpr);
            }
            if (coppa != null) {
                Yodo1Mas.getInstance().setCOPPA(coppa);
            }
            if (ccpa != null) {
                Yodo1Mas.getInstance().setCCPA(ccpa);
            }
            if (personalized != null) {
                Yodo1Mas.getInstance().setPersonalizedState(personalized);
            }
            privacyConfigured = true;
            Log.i(TAG, "Privacy settings updated (gdpr=" + gdpr + ", coppa=" + coppa + ", ccpa=" + ccpa + ")");
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Throwable t) {
            Log.e(TAG, "setPrivacySettings error: " + t.getMessage());
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void showUmpForExistingUser(PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("message", "Activity unavailable");
            call.resolve(ret);
            return;
        }
        if (!initialized) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("message", "Yodo1 MAS is not initialized yet");
            call.resolve(ret);
            return;
        }

        mainHandler.post(() -> {
            try {
                Yodo1Mas.getInstance().showUmpForExistingUser(activity, new OnUmpCompletedListener() {
                    @Override
                    public void onCompleted(@Nullable Yodo1MasUmpError cmpError) {
                        JSObject ret = new JSObject();
                        if (cmpError == null) {
                            Log.i(TAG, "UMP privacy form completed for existing user.");
                            ret.put("ok", true);
                        } else {
                            Log.w(TAG, "UMP existing-user flow returned (" + cmpError.getCode() + "): " + cmpError.getMessage());
                            ret.put("ok", false);
                            ret.put("code", cmpError.getCode());
                            ret.put("message", cmpError.getMessage());
                        }
                        call.resolve(ret);
                    }
                });
            } catch (Throwable t) {
                Log.e(TAG, "showUmpForExistingUser exception: " + t.getMessage());
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("message", t.getMessage());
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void showDebugger(PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        mainHandler.post(() -> {
            try {
                Yodo1Mas.getInstance().showDebugger(activity);
                call.resolve(new JSObject().put("ok", true));
            } catch (Throwable t) {
                Log.e(TAG, "showDebugger error: " + t.getMessage());
                call.resolve(new JSObject().put("ok", false));
            }
        });
    }

    @PluginMethod
    public void isRewardedLoaded(PluginCall call) {
        boolean loaded = false;
        try {
            loaded = initialized && Yodo1MasRewardAd.getInstance().isLoaded();
        } catch (Throwable t) {
            Log.w(TAG, "isRewardedLoaded error: " + t.getMessage());
        }
        call.resolve(new JSObject().put("loaded", loaded));
    }

    @PluginMethod
    public void isInterstitialLoaded(PluginCall call) {
        boolean loaded = false;
        try {
            loaded = initialized && Yodo1MasInterstitialAd.getInstance().isLoaded();
        } catch (Throwable t) {
            Log.w(TAG, "isInterstitialLoaded error: " + t.getMessage());
        }
        call.resolve(new JSObject().put("loaded", loaded));
    }

    @PluginMethod
    public void isBannerLoaded(PluginCall call) {
        call.resolve(new JSObject().put("loaded", bannerLoaded));
    }

    @PluginMethod
    public void loadRewarded(PluginCall call) {
        mainHandler.post(() -> {
            boolean started = loadRewardedInternal();
            call.resolve(new JSObject().put("loading", started));
        });
    }

    @PluginMethod
    public void showRewardedGems(PluginCall call) {
        showRewardedInternal(call.getString("placement", "free_gems"), call.getString("attemptId", ""), call);
    }

    @PluginMethod
    public void showRewardedContinue(PluginCall call) {
        showRewardedInternal(call.getString("placement", "continue_run"), call.getString("attemptId", ""), call);
    }

    @PluginMethod
    public void showRewardedAd(PluginCall call) {
        showRewardedInternal(call.getString("placement", "rewarded"), call.getString("attemptId", ""), call);
    }

    @PluginMethod
    public void loadInterstitial(PluginCall call) {
        mainHandler.post(() -> {
            boolean started = loadInterstitialInternal();
            call.resolve(new JSObject().put("loading", started));
        });
    }

    @PluginMethod
    public void showInterstitial(PluginCall call) {
        final String placement = call.getString("placement", "run_complete");
        mainHandler.post(() -> {
            Activity activity = getActivity();
            if (activity == null || activity.isFinishing()) {
                call.resolve(new JSObject().put("shown", false).put("reason", "activity_unavailable"));
                return;
            }
            if (!initialized) {
                call.resolve(new JSObject().put("shown", false).put("reason", "not_initialized"));
                return;
            }
            if (adOpen) {
                call.resolve(new JSObject().put("shown", false).put("reason", "ad_already_open"));
                return;
            }
            boolean ready = false;
            try {
                ready = Yodo1MasInterstitialAd.getInstance().isLoaded();
            } catch (Throwable t) {
                Log.w(TAG, "Error checking interstitial readiness: " + t.getMessage());
            }
            if (!ready) {
                loadInterstitialInternal();
                call.resolve(new JSObject().put("shown", false).put("reason", "not_loaded"));
                return;
            }
            try {
                activeInterstitialPlacement = placement;
                adOpen = true;
                Log.i(TAG, "Showing interstitial ad (placement=" + placement + ")");
                Yodo1MasInterstitialAd.getInstance().showAd(activity, placement);
                call.resolve(new JSObject().put("shown", true));
            } catch (Throwable t) {
                adOpen = false;
                Log.e(TAG, "showInterstitial failed: " + t.getMessage());
                emitAdEvent("adFailedToDisplay", "interstitial", placement, Yodo1MasError.CODE_ADVERT_SHOW_FAIL, t.getMessage());
                loadInterstitialInternal();
                call.resolve(new JSObject().put("shown", false).put("reason", "show_exception"));
            }
        });
    }

    @PluginMethod
    public void showBanner(PluginCall call) {
        String placement = call.getString("placement", "menu_banner");
        String size = call.getString("size", "banner");
        mainHandler.post(() -> {
            activeBannerPlacement = placement != null && !placement.isEmpty() ? placement : "menu_banner";
            activeBannerSize = resolveBannerSize(size);
            bannerRequestedVisible = true;
            if (!initialized) {
                Log.d(TAG, "Banner requested before MAS init completed; deferring.");
                call.resolve(new JSObject().put("shown", false).put("heightDp", currentBannerHeightDp));
                return;
            }
            boolean ok = showBannerInternal();
            call.resolve(new JSObject().put("shown", ok).put("heightDp", currentBannerHeightDp));
        });
    }

    @PluginMethod
    public void hideBanner(PluginCall call) {
        mainHandler.post(() -> {
            bannerRequestedVisible = false;
            if (bannerContainer != null) {
                bannerContainer.setVisibility(View.GONE);
            }
            emitBannerHeightChanged(0, false);
            call.resolve(new JSObject().put("hidden", true));
        });
    }

    private void showRewardedInternal(String placement, String attemptId, PluginCall call) {
        final String safePlacement = placement != null && !placement.isEmpty() ? placement : "rewarded";
        final String safeAttemptId = attemptId != null ? attemptId : "";

        mainHandler.post(() -> {
            Activity activity = getActivity();
            if (activity == null || activity.isFinishing()) {
                call.resolve(new JSObject().put("shown", false).put("reason", "activity_unavailable"));
                return;
            }
            if (!initialized) {
                call.resolve(new JSObject().put("shown", false).put("reason", "not_initialized"));
                return;
            }
            if (adOpen) {
                call.resolve(new JSObject().put("shown", false).put("reason", "ad_already_open"));
                return;
            }
            boolean ready = false;
            try {
                ready = Yodo1MasRewardAd.getInstance().isLoaded();
            } catch (Throwable t) {
                Log.w(TAG, "Error checking rewarded readiness: " + t.getMessage());
            }
            if (!ready) {
                loadRewardedInternal();
                call.resolve(new JSObject().put("shown", false).put("reason", "not_loaded"));
                return;
            }

            try {
                activeRewardPlacement = safePlacement;
                activeRewardAttemptId = safeAttemptId;
                activeRewardToken = UUID.randomUUID().toString();
                activeRewardEarned = false;
                adOpen = true;
                Log.i(TAG, "Showing rewarded ad (placement=" + safePlacement + ")");
                Yodo1MasRewardAd.getInstance().showAd(activity, safePlacement);
                call.resolve(new JSObject().put("shown", true).put("rewardToken", activeRewardToken));
            } catch (Throwable t) {
                adOpen = false;
                clearActiveRewardAttempt();
                Log.e(TAG, "showRewarded failed: " + t.getMessage());
                emitAdEvent("adFailedToDisplay", "rewarded", safePlacement, Yodo1MasError.CODE_ADVERT_SHOW_FAIL, t.getMessage());
                loadRewardedInternal();
                call.resolve(new JSObject().put("shown", false).put("reason", "show_exception"));
            }
        });
    }

    private void registerAdListenersOnce() {
        if (listenersRegistered) {
            return;
        }
        listenersRegistered = true;

        Yodo1MasRewardAd.getInstance().setAdListener(new Yodo1MasRewardAdListener() {
            @Override
            public void onRewardAdLoaded(Yodo1MasRewardAd ad) {
                mainHandler.post(() -> {
                    rewardedRetryAttempt = 0;
                    Log.i(TAG, "Rewarded ad loaded.");
                    emitAdEvent("adLoaded", "rewarded", activeRewardPlacement, 0, null);
                });
            }

            @Override
            public void onRewardAdFailedToLoad(Yodo1MasRewardAd ad, @NonNull Yodo1MasError error) {
                mainHandler.post(() -> {
                    int code = error != null ? error.getCode() : Yodo1MasError.CODE_ADVERT_LOAD_FAIL;
                    String msg = error != null ? error.getMessage() : "Rewarded load failed";
                    Log.w(TAG, "Rewarded ad failed to load (" + code + "): " + msg);
                    emitAdEvent("adFailedToLoad", "rewarded", activeRewardPlacement, code, msg);
                    scheduleRewardedRetry();
                });
            }

            @Override
            public void onRewardAdOpened(Yodo1MasRewardAd ad) {
                mainHandler.post(() -> {
                    adOpen = true;
                    Log.i(TAG, "Rewarded ad displayed (placement=" + activeRewardPlacement + ")");
                    emitAdEvent("adDisplayed", "rewarded", activeRewardPlacement, 0, null);
                });
            }

            @Override
            public void onRewardAdFailedToOpen(Yodo1MasRewardAd ad, @NonNull Yodo1MasError error) {
                mainHandler.post(() -> {
                    adOpen = false;
                    int code = error != null ? error.getCode() : Yodo1MasError.CODE_ADVERT_SHOW_FAIL;
                    String msg = error != null ? error.getMessage() : "Rewarded display failed";
                    String placement = activeRewardPlacement;
                    Log.w(TAG, "Rewarded ad failed to display (" + code + "): " + msg);
                    emitAdEvent("adFailedToDisplay", "rewarded", placement, code, msg);
                    clearActiveRewardAttempt();
                    loadRewardedInternal();
                });
            }

            @Override
            public void onRewardAdEarned(Yodo1MasRewardAd ad) {
                mainHandler.post(() -> {
                    // Only emit once per displayed ad attempt.
                    if (activeRewardEarned || activeRewardToken.isEmpty()) {
                        Log.w(TAG, "Ignoring duplicate or unexpected onRewardAdEarned callback.");
                        return;
                    }
                    activeRewardEarned = true;
                    Log.i(TAG, "Reward earned (placement=" + activeRewardPlacement + ")");
                    JSObject payload = new JSObject();
                    payload.put("adType", "rewarded");
                    payload.put("placement", activeRewardPlacement);
                    payload.put("attemptId", activeRewardAttemptId);
                    payload.put("rewardToken", activeRewardToken);
                    notifyListeners("rewardEarned", payload);
                });
            }

            @Override
            public void onRewardAdClosed(Yodo1MasRewardAd ad) {
                mainHandler.post(() -> {
                    adOpen = false;
                    String placement = activeRewardPlacement;
                    String attemptId = activeRewardAttemptId;
                    String token = activeRewardToken;
                    boolean earned = activeRewardEarned;
                    Log.i(TAG, "Rewarded ad dismissed (placement=" + placement + ", rewardEarned=" + earned + ")");
                    JSObject payload = new JSObject();
                    payload.put("adType", "rewarded");
                    payload.put("placement", placement);
                    payload.put("attemptId", attemptId);
                    payload.put("rewardToken", token);
                    payload.put("rewardEarned", earned);
                    notifyListeners("adDismissed", payload);
                    clearActiveRewardAttempt();
                    loadRewardedInternal();
                });
            }

            @Override
            public void onRewardAdClicked(Yodo1MasRewardAd ad) {
                mainHandler.post(() -> emitAdEvent("adClicked", "rewarded", activeRewardPlacement, 0, null));
            }
        });

        Yodo1MasInterstitialAd.getInstance().setAdListener(new Yodo1MasInterstitialAdListener() {
            @Override
            public void onInterstitialAdLoaded(Yodo1MasInterstitialAd ad) {
                mainHandler.post(() -> {
                    interstitialRetryAttempt = 0;
                    Log.i(TAG, "Interstitial ad loaded.");
                    emitAdEvent("adLoaded", "interstitial", activeInterstitialPlacement, 0, null);
                });
            }

            @Override
            public void onInterstitialAdFailedToLoad(Yodo1MasInterstitialAd ad, @NonNull Yodo1MasError error) {
                mainHandler.post(() -> {
                    int code = error != null ? error.getCode() : Yodo1MasError.CODE_ADVERT_LOAD_FAIL;
                    String msg = error != null ? error.getMessage() : "Interstitial load failed";
                    Log.w(TAG, "Interstitial ad failed to load (" + code + "): " + msg);
                    emitAdEvent("adFailedToLoad", "interstitial", activeInterstitialPlacement, code, msg);
                    scheduleInterstitialRetry();
                });
            }

            @Override
            public void onInterstitialAdOpened(Yodo1MasInterstitialAd ad) {
                mainHandler.post(() -> {
                    adOpen = true;
                    Log.i(TAG, "Interstitial ad displayed (placement=" + activeInterstitialPlacement + ")");
                    emitAdEvent("adDisplayed", "interstitial", activeInterstitialPlacement, 0, null);
                });
            }

            @Override
            public void onInterstitialAdFailedToOpen(Yodo1MasInterstitialAd ad, @NonNull Yodo1MasError error) {
                mainHandler.post(() -> {
                    adOpen = false;
                    int code = error != null ? error.getCode() : Yodo1MasError.CODE_ADVERT_SHOW_FAIL;
                    String msg = error != null ? error.getMessage() : "Interstitial display failed";
                    Log.w(TAG, "Interstitial ad failed to display (" + code + "): " + msg);
                    emitAdEvent("adFailedToDisplay", "interstitial", activeInterstitialPlacement, code, msg);
                    loadInterstitialInternal();
                });
            }

            @Override
            public void onInterstitialAdClosed(Yodo1MasInterstitialAd ad) {
                mainHandler.post(() -> {
                    adOpen = false;
                    Log.i(TAG, "Interstitial ad dismissed (placement=" + activeInterstitialPlacement + ")");
                    JSObject payload = new JSObject();
                    payload.put("adType", "interstitial");
                    payload.put("placement", activeInterstitialPlacement);
                    notifyListeners("adDismissed", payload);
                    loadInterstitialInternal();
                });
            }

            @Override
            public void onInterstitialAdClicked(Yodo1MasInterstitialAd ad) {
                mainHandler.post(() -> emitAdEvent("adClicked", "interstitial", activeInterstitialPlacement, 0, null));
            }
        });
    }

    private boolean loadRewardedInternal() {
        Activity activity = getActivity();
        if (!initialized || activity == null || activity.isFinishing()) {
            return false;
        }
        try {
            if (Yodo1MasRewardAd.getInstance().isLoaded()) {
                return false;
            }
            Yodo1MasRewardAd.getInstance().loadAd(activity);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "loadRewardedInternal error: " + t.getMessage());
            return false;
        }
    }

    private void scheduleRewardedRetry() {
        rewardedRetryAttempt = Math.min(MAX_RETRY_EXPONENT, rewardedRetryAttempt + 1);
        long delayMs = Math.max(10000L, (1L << rewardedRetryAttempt) * 1000L);
        mainHandler.postDelayed(this::loadRewardedInternal, delayMs);
    }

    private boolean loadInterstitialInternal() {
        Activity activity = getActivity();
        if (!initialized || activity == null || activity.isFinishing()) {
            return false;
        }
        try {
            if (Yodo1MasInterstitialAd.getInstance().isLoaded()) {
                return false;
            }
            Yodo1MasInterstitialAd.getInstance().loadAd(activity);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "loadInterstitialInternal error: " + t.getMessage());
            return false;
        }
    }

    private void scheduleInterstitialRetry() {
        interstitialRetryAttempt = Math.min(MAX_RETRY_EXPONENT, interstitialRetryAttempt + 1);
        long delayMs = Math.max(10000L, (1L << interstitialRetryAttempt) * 1000L);
        mainHandler.postDelayed(this::loadInterstitialInternal, delayMs);
    }

    private boolean showBannerInternal() {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            return false;
        }

        try {
            if (bannerContainer == null || bannerAdView == null) {
                ViewGroup root = activity.findViewById(android.R.id.content);
                if (root == null) {
                    return false;
                }

                bannerContainer = new FrameLayout(activity);
                bannerContainer.setBackgroundColor(Color.TRANSPARENT);
                FrameLayout.LayoutParams containerParams = new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL
                );
                bannerContainer.setLayoutParams(containerParams);

                // Keep the banner above Android gesture / navigation bars and cutouts.
                ViewCompat.setOnApplyWindowInsetsListener(bannerContainer, (view, insets) -> {
                    Insets bars = insets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                    );
                    ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) view.getLayoutParams();
                    if (lp != null && lp.bottomMargin != bars.bottom) {
                        lp.bottomMargin = bars.bottom;
                        view.setLayoutParams(lp);
                    }
                    return insets;
                });

                bannerAdView = new Yodo1MasBannerAdView(activity);
                bannerAdView.setAdSize(activeBannerSize);
                bannerAdView.setAdPlacement(activeBannerPlacement);
                bannerAdView.setAdListener(new Yodo1MasBannerAdListener() {
                    @Override
                    public void onBannerAdLoaded(Yodo1MasBannerAdView view) {
                        mainHandler.post(() -> {
                            bannerLoaded = true;
                            bannerLoading = false;
                            currentBannerHeightDp = activeBannerSize == Yodo1MasBannerAdSize.LargeBanner ? 100 : DEFAULT_BANNER_HEIGHT_DP;
                            Log.i(TAG, "Banner ad loaded (heightDp=" + currentBannerHeightDp + ").");
                            if (bannerContainer != null) {
                                bannerContainer.setVisibility(bannerRequestedVisible ? View.VISIBLE : View.GONE);
                            }
                            emitAdEvent("adLoaded", "banner", activeBannerPlacement, 0, null);
                            emitBannerHeightChanged(bannerRequestedVisible ? currentBannerHeightDp : 0, bannerRequestedVisible);
                        });
                    }

                    @Override
                    public void onBannerAdFailedToLoad(Yodo1MasBannerAdView view, @NonNull Yodo1MasError error) {
                        mainHandler.post(() -> {
                            bannerLoading = false;
                            int code = error != null ? error.getCode() : Yodo1MasError.CODE_ADVERT_LOAD_FAIL;
                            String msg = error != null ? error.getMessage() : "Banner load failed";
                            Log.w(TAG, "Banner ad failed to load (" + code + "): " + msg);
                            emitAdEvent("adFailedToLoad", "banner", activeBannerPlacement, code, msg);
                            if (!bannerLoaded) {
                                emitBannerHeightChanged(0, false);
                            }
                        });
                    }

                    @Override
                    public void onBannerAdOpened(Yodo1MasBannerAdView view) {
                        mainHandler.post(() -> emitAdEvent("adDisplayed", "banner", activeBannerPlacement, 0, null));
                    }

                    @Override
                    public void onBannerAdFailedToOpen(Yodo1MasBannerAdView view, @NonNull Yodo1MasError error) {
                        mainHandler.post(() -> {
                            int code = error != null ? error.getCode() : Yodo1MasError.CODE_ADVERT_SHOW_FAIL;
                            String msg = error != null ? error.getMessage() : "Banner display failed";
                            Log.w(TAG, "Banner ad failed to open (" + code + "): " + msg);
                            emitAdEvent("adFailedToDisplay", "banner", activeBannerPlacement, code, msg);
                        });
                    }

                    @Override
                    public void onBannerAdClosed(Yodo1MasBannerAdView view) {
                        mainHandler.post(() -> {
                            JSObject payload = new JSObject();
                            payload.put("adType", "banner");
                            payload.put("placement", activeBannerPlacement);
                            notifyListeners("adDismissed", payload);
                        });
                    }

                    @Override
                    public void onBannerAdClicked(Yodo1MasBannerAdView view) {
                        mainHandler.post(() -> emitAdEvent("adClicked", "banner", activeBannerPlacement, 0, null));
                    }
                });

                float density = activity.getResources().getDisplayMetrics().density;
                int heightDp = activeBannerSize == Yodo1MasBannerAdSize.LargeBanner ? 100 : DEFAULT_BANNER_HEIGHT_DP;
                int widthPx = activeBannerSize == Yodo1MasBannerAdSize.AdaptiveBanner
                    ? ViewGroup.LayoutParams.MATCH_PARENT
                    : Math.round(320 * density);
                int heightPx = activeBannerSize == Yodo1MasBannerAdSize.AdaptiveBanner
                    ? ViewGroup.LayoutParams.WRAP_CONTENT
                    : Math.round(heightDp * density);

                FrameLayout.LayoutParams bannerParams = new FrameLayout.LayoutParams(
                    widthPx,
                    heightPx,
                    Gravity.CENTER_HORIZONTAL | Gravity.BOTTOM
                );
                bannerContainer.addView(bannerAdView, bannerParams);
                bannerContainer.setVisibility(View.GONE);
                root.addView(bannerContainer);
                ViewCompat.requestApplyInsets(bannerContainer);
            }

            if (bannerLoaded) {
                bannerContainer.setVisibility(View.VISIBLE);
                emitBannerHeightChanged(currentBannerHeightDp, true);
                return true;
            }

            if (!bannerLoading) {
                bannerLoading = true;
                Log.i(TAG, "Loading banner ad (placement=" + activeBannerPlacement + ")");
                bannerAdView.loadAd();
            }
            return true;
        } catch (Throwable t) {
            bannerLoading = false;
            Log.e(TAG, "showBannerInternal error: " + t.getMessage());
            return false;
        }
    }

    private Yodo1MasBannerAdSize resolveBannerSize(String size) {
        if ("largeBanner".equalsIgnoreCase(size)) {
            return Yodo1MasBannerAdSize.LargeBanner;
        }
        if ("adaptiveBanner".equalsIgnoreCase(size)) {
            return Yodo1MasBannerAdSize.AdaptiveBanner;
        }
        return Yodo1MasBannerAdSize.Banner;
    }

    private void clearActiveRewardAttempt() {
        activeRewardPlacement = "";
        activeRewardAttemptId = "";
        activeRewardToken = "";
        activeRewardEarned = false;
    }

    private void emitInitEvent(boolean success, int errorCode, @Nullable String errorMessage) {
        JSObject payload = buildStatusObject();
        payload.put("success", success);
        if (!success) {
            payload.put("errorCode", errorCode);
            payload.put("errorMessage", errorMessage != null ? errorMessage : "");
        }
        notifyListeners("masInitialized", payload);
    }

    private void emitAdEvent(String eventName, String adType, @Nullable String placement, int code, @Nullable String message) {
        JSObject payload = new JSObject();
        payload.put("adType", adType);
        if (placement != null && !placement.isEmpty()) {
            payload.put("placement", placement);
        }
        if (code != 0) {
            payload.put("code", code);
        }
        if (message != null && !message.isEmpty()) {
            payload.put("message", message);
        }
        notifyListeners(eventName, payload);
    }

    private void emitBannerHeightChanged(int heightDp, boolean visible) {
        JSObject payload = new JSObject();
        payload.put("heightDp", heightDp);
        payload.put("visible", visible);
        notifyListeners("bannerHeightChanged", payload);
    }

    private JSObject buildStatusObject() {
        JSObject obj = new JSObject();
        obj.put("initialized", initialized);
        obj.put("initializing", initializing);
        obj.put("sdkVersion", safeSdkVersion());
        obj.put("consentFlowUserGeography", safeGeography());
        obj.put("userAge", safeUserAge());
        boolean rewardedReady = false;
        boolean interstitialReady = false;
        try {
            if (initialized) {
                rewardedReady = Yodo1MasRewardAd.getInstance().isLoaded();
                interstitialReady = Yodo1MasInterstitialAd.getInstance().isLoaded();
            }
        } catch (Throwable ignored) {
        }
        obj.put("rewardedLoaded", rewardedReady);
        obj.put("interstitialLoaded", interstitialReady);
        obj.put("bannerLoaded", bannerLoaded);
        obj.put("bannerVisible", bannerContainer != null && bannerContainer.getVisibility() == View.VISIBLE);
        if (lastInitErrorCode != 0) {
            obj.put("errorCode", lastInitErrorCode);
            obj.put("errorMessage", lastInitErrorMessage);
        }
        return obj;
    }

    private String resolveAppKey(Context context, PluginCall call) {
        String fromCall = call.getString("appKey", null);
        if (fromCall != null && !fromCall.trim().isEmpty()) {
            return fromCall.trim();
        }
        String fromRes = getStringResource(context, "yodo1_mas_app_key");
        if (fromRes != null && !fromRes.trim().isEmpty()) {
            return fromRes.trim();
        }
        return "";
    }

    private String getStringResource(Context context, String name) {
        int resId = context.getResources().getIdentifier(name, "string", context.getPackageName());
        return resId != 0 ? context.getString(resId) : "";
    }

    private boolean getBoolResource(Context context, String name, boolean fallback) {
        int resId = context.getResources().getIdentifier(name, "bool", context.getPackageName());
        return resId != 0 ? context.getResources().getBoolean(resId) : fallback;
    }

    private String safeSdkVersion() {
        try {
            String v = Yodo1Mas.getSdkVersion();
            return v != null ? v : "4.18.2";
        } catch (Throwable ignored) {
            return "4.18.2";
        }
    }

    private String safeGeography() {
        try {
            Yodo1MasSdkConfiguration config = Yodo1Mas.getInstance().getConfiguration();
            if (config != null && config.getConsentFlowUserGeography() != null) {
                return config.getConsentFlowUserGeography().name();
            }
        } catch (Throwable ignored) {
        }
        return "UNKNOWN";
    }

    private int safeUserAge() {
        try {
            return Yodo1Mas.getInstance().getUserAge();
        } catch (Throwable ignored) {
            return 0;
        }
    }

    @Override
    protected void handleOnDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (bannerAdView != null) {
            try {
                bannerAdView.destroy();
            } catch (Throwable ignored) {
            }
            bannerAdView = null;
        }
        if (bannerContainer != null && bannerContainer.getParent() instanceof ViewGroup) {
            ((ViewGroup) bannerContainer.getParent()).removeView(bannerContainer);
        }
        bannerContainer = null;
        bannerLoaded = false;
        bannerLoading = false;
        super.handleOnDestroy();
    }
}
