export interface Yodo1MasInitOptions {
  /** Optional override; defaults to Android R.string.yodo1_mas_app_key */
  appKey?: string;
  enableUserPrivacyDialog?: boolean;
  enableUMP?: boolean;
  privacyPolicyUrl?: string;
  userAgreementUrl?: string;
}

export interface Yodo1MasPrivacyOptions {
  gdpr?: boolean;
  coppa?: boolean;
  ccpa?: boolean;
  personalized?: boolean;
}

export interface Yodo1MasShowRewardedOptions {
  placement?: string;
  attemptId?: string;
}

export interface Yodo1MasShowInterstitialOptions {
  placement?: string;
}

export interface Yodo1MasBannerOptions {
  placement?: string;
  /** Standard 320x50 banner matches Versor #menuAdSlot */
  size?: 'banner' | 'largeBanner' | 'adaptiveBanner';
}

export interface Yodo1MasStatus {
  initialized: boolean;
  initializing: boolean;
  sdkVersion: string;
  consentFlowUserGeography: 'GDPR' | 'OTHER' | 'UNKNOWN';
  userAge: number;
  rewardedLoaded: boolean;
  interstitialLoaded: boolean;
  bannerLoaded: boolean;
  bannerVisible: boolean;
  errorCode?: number;
  errorMessage?: string;
}

export interface Yodo1MasPlugin {
  initialize(options?: Yodo1MasInitOptions): Promise<Yodo1MasStatus>;
  getStatus(): Promise<Yodo1MasStatus>;
  setPrivacySettings(options: Yodo1MasPrivacyOptions): Promise<{ ok: boolean }>;
  showUmpForExistingUser(): Promise<{ ok: boolean; code?: number; message?: string }>;
  showDebugger(): Promise<{ ok: boolean }>;
  isRewardedLoaded(): Promise<{ loaded: boolean }>;
  isInterstitialLoaded(): Promise<{ loaded: boolean }>;
  isBannerLoaded(): Promise<{ loaded: boolean }>;
  loadRewarded(): Promise<{ loading: boolean }>;
  showRewardedGems(options?: Yodo1MasShowRewardedOptions): Promise<{ shown: boolean; reason?: string }>;
  showRewardedContinue(options?: Yodo1MasShowRewardedOptions): Promise<{ shown: boolean; reason?: string }>;
  showRewardedAd(options?: Yodo1MasShowRewardedOptions): Promise<{ shown: boolean; reason?: string }>;
  loadInterstitial(): Promise<{ loading: boolean }>;
  showInterstitial(options?: Yodo1MasShowInterstitialOptions): Promise<{ shown: boolean; reason?: string }>;
  showBanner(options?: Yodo1MasBannerOptions): Promise<{ shown: boolean; heightDp?: number }>;
  hideBanner(): Promise<{ hidden: boolean }>;
}
