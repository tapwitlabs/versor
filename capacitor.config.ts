import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.tapwitlabs.versor',
  appName: 'Versor',
  webDir: 'www',
  plugins: {
    Yodo1Mas: {
      enableUserPrivacyDialog: true,
      enableUMP: true,
      privacyPolicyUrl: '',
      userAgreementUrl: ''
    }
  }
};

export default config;
