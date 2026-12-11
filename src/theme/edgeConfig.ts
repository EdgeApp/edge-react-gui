import type { AppConfig } from '../types/types'
import { edgeDark } from './variables/edgeDark'
import { edgeLight } from './variables/edgeLight'

export const edgeConfig: AppConfig = {
  appId: undefined,
  appName: 'Edge',
  appNameShort: 'Edge',
  appStore:
    'https://apps.apple.com/us/app/edge-crypto-bitcoin-wallet/id1344400091',
  backupAccountSite: 'https://edge.app/light-account-creation/',
  configName: 'edge',
  darkTheme: edgeDark,
  pendingTxLearnMoreUrl:
    'https://support.edge.app/en/articles/13892385-why-is-my-transaction-still-pending',
  zcashMigrationLearnMoreUrl: 'https://support.edge.app/articles/16111542',
  largeUtxoWalletLearnMoreUrl:
    'https://support.edge.app/en/articles/17129745-what-does-the-large-wallet-card-mean',
  defaultWallets: [
    { pluginId: 'bitcoin', tokenId: null },
    { pluginId: 'ethereum', tokenId: null },
    { pluginId: 'solana', tokenId: null },
    { pluginId: 'tron', tokenId: null },
    { pluginId: 'hyperevm', tokenId: null },
    { pluginId: 'litecoin', tokenId: null },
    { pluginId: 'dash', tokenId: null }
  ],
  priorityWallets: [
    { pluginId: 'monero', tokenId: null },
    { pluginId: 'zcash', tokenId: null }
  ],
  forceCloseUrl:
    'https://support.edge.app/hc/en-us/articles/26702768694811-How-to-force-close-Edge-Android-and-iOS',
  ip2faSite:
    'https://support.edge.app/hc/en-us/articles/7018106439579-Edge-Security-IP-Validation-and-2FA',
  knowledgeBase: 'https://help.edge.app/support/home',
  lightTheme: edgeLight,
  notificationServers: ['https://push2.edge.app'],
  phoneNumber: '+1-619-777-5688',
  playStore:
    'https://play.google.com/store/apps/details?id=co.edgesecure.app&hl=en_US',
  referralServers: ['https://referral1.edge.app'],
  supportsEdgeLogin: true,
  supportEmail: 'support@edge.app',
  supportContactSite: 'https://support.edge.app/hc/en-us/requests/new',
  supportSite: 'https://help.edge.app/support/tickets/new',
  termsOfServiceSite: 'https://edge.app/tos/',
  website: 'https://edge.app',
  referralAppShareUrl: 'https://dl.edge.app',
  intercomAppId: 'ourx4xix',
  supportChatSite: 'https://support.edge.app/hc/en-us?chat=open',
  quickActions: {
    uninstallWarningUrl:
      'https://support.edge.app/en/articles/14439418-warning-don-t-uninstall-edge-without-your-login-credentials',
    contactSupportUrl:
      'https://support.edge.app/en/articles/14054649-need-help-reach-out-via-our-chat-bubble?chat=open'
  }
}
