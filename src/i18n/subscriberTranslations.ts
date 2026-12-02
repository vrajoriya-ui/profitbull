import { SubscriberLanguageCode } from '../types/scanner';

export interface LanguageOption {
  code: SubscriberLanguageCode;
  nativeName: string;
  englishName: string;
  shortLabel: string;
}

export const SUBSCRIBER_LANGUAGES: LanguageOption[] = [
  { code: 'en', nativeName: 'English', englishName: 'English', shortLabel: 'EN' },
  { code: 'hi', nativeName: 'हिन्दी', englishName: 'Hindi', shortLabel: 'हिन्दी' },
  { code: 'mr', nativeName: 'मराठी', englishName: 'Marathi', shortLabel: 'मराठी' },
  { code: 'gu', nativeName: 'ગુજરાતી', englishName: 'Gujarati', shortLabel: 'ગુજરાતી' },
  { code: 'ta', nativeName: 'தமிழ்', englishName: 'Tamil', shortLabel: 'தமிழ்' },
];

export interface DisclaimerTranslationSet {
  title: string;
  subtitle: string;
  mandatoryAcceptance: string;
  versionLabel: string;
  subscriberLabel: string;
  signOut: string;
  loadingText: string;
  footerNote: string;
  checkboxText: string;
  futureLoginNote: string;
  agreeAndContinue: string;
  savingAcceptance: string;
  networkError: string;
  sections: {
    number: number;
    title: string;
    content: string;
  }[];
}

export interface SubscriberTranslations {
  languageName: string;
  common: {
    language: string;
    changeLanguage: string;
    chooseLanguageHint: string;
    logout: string;
    signOut: string;
    done: string;
    loadingApp: string;
    verifyingSession: string;
  };
  nav: {
    overview: string;
    signals: string;
    autoBot: string;
    performance: string;
    paperTrading: string;
    pipeline: string;
    myPlan: string;
    renew: string;
    adminConsole: string;
  };
  toolbar: {
    simpleView: string;
    fullView: string;
    soundOn: string;
    muted: string;
    settings: string;
    refreshLive: string;
    refreshing: string;
    daysLeft: string;
    expiresIn: string;
    renewPlan: string;
    footerToolNotice: string;
    footerDisclaimerNotice: string;
  };
  accessGate: {
    portalTitle: string;
    heroHeading: string;
    heroSubheading: string;
    subscriberTab: string;
    formTitle: string;
    formHint: string;
    mobileLabel: string;
    mobilePlaceholder: string;
    fullNameLabel: string;
    optionalTag: string;
    fullNamePlaceholder: string;
    verifyButton: string;
    verifyingButton: string;
    recheckButton: string;
    enterSubscriberPage: string;
    liveWatchHint: string;
    step1: string;
    step2: string;
    step3: string;
    plansHeading: string;
    plansSubheading: string;
    recommended: string;
    oneMonthValidity: string;
    threeMonthsValidity: string;
    plansFooterNote: string;
    notApprovedMsg: string;
    expiredMsg: string;
    deactivatedMsg: string;
    disabledMsg: string;
  };
  disclaimer: DisclaimerTranslationSet;
  settingsModal: {
    title: string;
    subtitle: string;
    displayLanguageTitle: string;
    displayLanguageSubtitle: string;
    audioNotificationsHeading: string;
    audioSynthesizerTitle: string;
    audioSynthesizerDesc: string;
    hapticTitle: string;
    hapticDesc: string;
    pushTitle: string;
    pushDesc: string;
    pushEnabled: string;
    pushAllow: string;
    breakoutModeHeading: string;
    ltpInstantTitle: string;
    ltpInstantDesc: string;
    candleCloseTitle: string;
    candleCloseDesc: string;
    sessionFeedHeading: string;
    marketClockSource: string;
    liveIst: string;
    replay: string;
    provider: string;
    feedType: string;
    latency: string;
    approvedSubscriber: string;
    administrator: string;
  };
  marketOverview: {
    liveNseSession: string;
    momentumFeed: string;
    replayLabel: string;
    updated: string;
    niftyIndex: string;
    pts: string;
    marketDirection: string;
    bullishWatchlist: string;
    bearishWatchlist: string;
    clearancePending: string;
    candle915: string;
    volumeSentiment: string;
    dominantSide: string;
    scannerStage: string;
    activeScan: string;
    preLockScan: string;
    waiting920: string;
    allFiltersActive: string;
    locksAt925: string;
    volumeFlowHeading: string;
    gainers: string;
    losers: string;
    showBar: string;
    hideBar: string;
    candleFormingNotice: string;
    redCandleNotice: string;
    dojiCandleNotice: string;
  };
  signalsAndLists: {
    breakoutSignalsTitle: string;
    activeSuffix: string;
    breakoutSignalsDesc: string;
    ltpInstant: string;
    candleClose: string;
    testCall: string;
    testPut: string;
    clearLog: string;
    monitoringHeading: string;
    monitoringDesc: string;
    topBullishTitle: string;
    topBullishSub: string;
    longWatchlist: string;
    topBearishTitle: string;
    topBearishSub: string;
    shortWatchlist: string;
    noBullishStocks: string;
    noBearishStocks: string;
    refHigh: string;
    refLow: string;
    oiSpurt: string;
    volume: string;
    breakoutDistance: string;
    shortlistTitle: string;
    stocksSuffix: string;
    shortlistDesc: string;
    niftyFilter: string;
  };
  subscriptionPage: {
    activeStatus: string;
    expiredStatus: string;
    pendingPlanStatus: string;
    renewHeading: string;
    activePlanHeading: string;
    choosePlanHeading: string;
    startedLabel: string;
    expiresLabel: string;
    openScanner: string;
    oneMonthLabel: string;
    threeMonthsBestValue: string;
    currentPlan: string;
    startDate: string;
    expiryDate: string;
    managedByAdmin: string;
    contactAdminUpgrade: string;
    myBrokerApiTitle: string;
    encryptedStorageNote: string;
    verifiedReady: string;
    attentionNeeded: string;
    savedSecurely: string;
    notConfigured: string;
    updateApiDetails: string;
  };
  performance: {
    title: string;
    exportCsv: string;
    exporting: string;
    allFilter: string;
    searchPlaceholder: string;
    noTradesYet: string;
  };
  fo: {
    heading: string;
    subheading: string;
    squareOffAll: string;
    totalTrades: string;
    openNow: string;
    targetHits: string;
    slHits: string;
    recoveryAmount: string;
    remainingTrades: string;
    liveNetPnl: string;
    dailyLossCap: string;
    squareOffStatus: string;
    openPositionsTitle: string;
    signalsTitle: string;
  };
}

const EN_TRANSLATIONS: SubscriberTranslations = {
  languageName: 'English',
  common: {
    language: 'Language',
    changeLanguage: 'Change Language',
    chooseLanguageHint: 'Applies immediately across your subscriber dashboard, disclaimer, and alerts.',
    logout: 'Logout',
    signOut: 'Sign Out',
    done: 'Done',
    loadingApp: 'Loading NSE Intraday Scanner...',
    verifyingSession: 'Verifying session...',
  },
  nav: {
    overview: 'Overview',
    signals: 'Signals',
    autoBot: 'Auto Bot',
    performance: 'Performance',
    paperTrading: 'Paper Trading',
    pipeline: 'Pipeline',
    myPlan: 'My Plan',
    renew: 'Renew',
    adminConsole: 'Admin Console',
  },
  toolbar: {
    simpleView: 'Simple View',
    fullView: 'Full View',
    soundOn: 'Sound On',
    muted: 'Muted',
    settings: 'Settings',
    refreshLive: 'Refresh Live',
    refreshing: 'Refreshing...',
    daysLeft: 'd left',
    expiresIn: 'expires in',
    renewPlan: 'Renew Plan',
    footerToolNotice: 'NSE Smart Intraday Scanner · Intraday Technical Screening Terminal',
    footerDisclaimerNotice: 'Informational market analysis tool only. Not investment advice.',
  },
  accessGate: {
    portalTitle: 'Subscriber Access Portal',
    heroHeading: 'Subscriber Mobile Access',
    heroSubheading:
      'Enter your Admin-approved mobile number to verify your subscription plan and access the NSE Intraday Scanner.',
    subscriberTab: 'Subscriber Access',
    formTitle: 'Enter Registered Mobile Number',
    formHint:
      'Only Administrator-approved and active mobile numbers can log in. One account allows one active device at a time.',
    mobileLabel: 'Registered Mobile Number',
    mobilePlaceholder: 'Enter 10-digit mobile number',
    fullNameLabel: 'Full Name',
    optionalTag: '(Optional)',
    fullNamePlaceholder: 'Your name',
    verifyButton: 'Verify & Access Subscriber Page',
    verifyingButton: 'Verifying Access...',
    recheckButton: 'Recheck Status',
    enterSubscriberPage: 'Enter Subscriber Page',
    liveWatchHint:
      'Connected to live Admin status updates. Once Admin approves and activates your subscription, this screen updates automatically.',
    step1: '1. Enter Mobile',
    step2: '2. Admin Approval & Plan',
    step3: '3. Subscriber Access',
    plansHeading: 'Subscription Plans',
    plansSubheading: 'Assigned by Administrator after mobile approval',
    recommended: 'Recommended',
    oneMonthValidity: '1 Calendar Month Validity',
    threeMonthsValidity: '3 Calendar Months Validity',
    plansFooterNote:
      'Admin-verified mobile number + active subscription plan are required for access. Need activation or renewal? Contact your Administrator.',
    notApprovedMsg: 'Your mobile number is not approved. Please contact the Administrator.',
    expiredMsg: 'Your subscription has expired. Please contact Admin for renewal.',
    deactivatedMsg:
      'Your subscription has been deactivated by the administrator. Please contact admin for assistance.',
    disabledMsg: 'Account disabled contact to Admin',
  },
  disclaimer: {
    title: 'DISCLAIMER – SHARE MARKET TRADING',
    subtitle: 'Important Risk Disclosure for Subscribers',
    mandatoryAcceptance: 'Mandatory Acceptance',
    versionLabel: 'Version',
    subscriberLabel: 'Subscriber',
    signOut: 'Sign Out',
    loadingText: 'Loading risk disclosure terms...',
    footerNote: 'TRADE RESPONSIBLY. PROTECT YOUR CAPITAL.',
    checkboxText:
      'I Agree & Accept the Disclaimer — I confirm that I have read, understood, and accepted this disclaimer before accessing the Profit Bull subscriber dashboard.',
    futureLoginNote: 'Once accepted for this version, future logins open your dashboard directly.',
    agreeAndContinue: 'I Agree — Open Subscriber Dashboard',
    savingAcceptance: 'Saving Acceptance...',
    networkError: 'Network error while saving acceptance. Please try again.',
    sections: [
      {
        number: 1,
        title: 'No Guaranteed Returns',
        content:
          'Share market trading involves market risks. Profit Bull does not guarantee any profit, fixed returns, or successful trades.',
      },
      {
        number: 2,
        title: 'Educational and Informational Purpose',
        content:
          'All stock recommendations, trading signals, market analysis, entry prices, stop-loss levels, and target prices are provided strictly for educational and informational purposes.',
      },
      {
        number: 3,
        title: 'Investment Risk',
        content:
          'Trading in equity, futures & options (F&O), intraday, and other market instruments involves substantial financial risk. You may lose part or all of your invested capital.',
      },
      {
        number: 4,
        title: 'No Financial Advice',
        content:
          'Information provided through this platform should not be considered personalized investment advice. Subscribers should consult a SEBI-registered investment adviser before making investment decisions.',
      },
      {
        number: 5,
        title: 'Independent Decisions',
        content:
          'Subscribers are solely responsible for their own trading and investment decisions. Always conduct your own research and assess your risk-taking capacity.',
      },
      {
        number: 6,
        title: 'Market Volatility',
        content:
          'Stock prices can change rapidly due to market conditions, news, economic events, and other factors. Actual execution prices and returns may differ from displayed signals.',
      },
      {
        number: 7,
        title: 'Limitation of Liability',
        content:
          'Profit Bull, its owners, administrators, employees, and associated persons shall not be responsible for any direct or indirect financial losses arising from the use of information or signals provided on the platform, to the extent permitted by applicable law.',
      },
      {
        number: 8,
        title: 'Subscription Charges',
        content:
          'Subscription fees are charges for access to platform features and services. Payment of subscription fees does not guarantee profits or returns.',
      },
      {
        number: 9,
        title: 'No Refund Against Trading Losses',
        content:
          'Subscribers cannot claim compensation or refunds for losses incurred through trading activities.',
      },
      {
        number: 10,
        title: 'Acceptance of Disclaimer',
        content:
          'By accessing or using the Profit Bull platform, subscribers acknowledge that they have read, understood, and agreed to this disclaimer.',
      },
    ],
  },
  settingsModal: {
    title: 'Scanner & Alert Settings',
    subtitle: 'Configure display language, alert modes, audio feedback, and market replay.',
    displayLanguageTitle: 'Display Language',
    displayLanguageSubtitle: 'Choose your preferred language for subscriber screens & risk disclosures',
    audioNotificationsHeading: 'Alert Audio & Notifications',
    audioSynthesizerTitle: 'Audio Alert Synthesizer',
    audioSynthesizerDesc: 'Distinct chime for Buy Call and Buy Put breakouts',
    hapticTitle: 'Mobile Haptic Vibration',
    hapticDesc: 'Vibration alert when price crosses breakout levels',
    pushTitle: 'Browser Push Alerts',
    pushDesc: 'Notify when browser tab is in background',
    pushEnabled: 'Enabled',
    pushAllow: 'Allow',
    breakoutModeHeading: 'Breakout Detection Mode',
    ltpInstantTitle: '1. LTP Instant',
    ltpInstantDesc: 'Triggers the moment live LTP crosses the breakout level.',
    candleCloseTitle: '2. 1-Min Candle Close',
    candleCloseDesc: 'Confirms 1-minute candle close outside reference level.',
    sessionFeedHeading: 'Session Feed Mode',
    marketClockSource: 'Market Clock Source',
    liveIst: 'Live IST',
    replay: 'Replay',
    provider: 'Provider',
    feedType: 'Feed Type',
    latency: 'Latency',
    approvedSubscriber: 'Approved Subscriber',
    administrator: 'Administrator',
  },
  marketOverview: {
    liveNseSession: 'Live NSE Session',
    momentumFeed: 'Daily F&O Momentum Feed',
    replayLabel: 'Simulation Replay',
    updated: 'Updated',
    niftyIndex: 'NIFTY 50 Index',
    pts: 'pts',
    marketDirection: 'Market Direction',
    bullishWatchlist: 'Long & short watchlists active',
    bearishWatchlist: 'Bearish short watchlist only',
    clearancePending: 'Evaluation in progress',
    candle915: 'Session Signal',
    volumeSentiment: 'Volume Sentiment',
    dominantSide: 'Dominant side',
    scannerStage: 'Signal Status',
    activeScan: 'Live Feed',
    preLockScan: 'Warming Up',
    waiting920: 'Standby',
    allFiltersActive: 'Live signal monitoring active',
    locksAt925: 'Signals unlock shortly',
    volumeFlowHeading: 'Gainers vs. Losers Volume Flow',
    gainers: 'Gainers',
    losers: 'Losers',
    showBar: 'Show Bar',
    hideBar: 'Hide Bar',
    candleFormingNotice:
      'Market Opening Session: Watchlists and live breakout signals unlock automatically once direction stabilizes.',
    redCandleNotice:
      'Bearish Market Bias Active: Bearish opportunities are prioritized to align with downward index momentum.',
    dojiCandleNotice:
      'Neutral Market Session: Index is flat at open. Directional bias updates once a clear range breaks.',
  },
  signalsAndLists: {
    breakoutSignalsTitle: 'Breakout Signals',
    activeSuffix: 'Active',
    breakoutSignalsDesc:
      'Triggered when live price crosses above the Call breakout level or below the Put breakdown level.',
    ltpInstant: 'LTP Instant',
    candleClose: '1-Min Candle Close',
    testCall: 'Test Call',
    testPut: 'Test Put',
    clearLog: 'Clear Log',
    monitoringHeading: 'Monitoring for Active Breakouts',
    monitoringDesc:
      'Active F&O breakout cards and audio alerts appear here automatically as soon as trigger levels breach.',
    topBullishTitle: 'Top 2 Bullish Picks',
    topBullishSub: 'High-conviction momentum watchlist',
    longWatchlist: 'Long Watchlist',
    topBearishTitle: 'Top 2 Bearish Picks',
    topBearishSub: 'High-conviction momentum watchlist',
    shortWatchlist: 'Short Watchlist',
    noBullishStocks: 'No active bullish picks right now. Opportunities appear automatically when momentum aligns.',
    noBearishStocks: 'No active bearish picks right now. Opportunities appear automatically when momentum aligns.',
    refHigh: 'Breakout Level',
    refLow: 'Breakdown Level',
    oiSpurt: 'OI Spurt',
    volume: 'Volume',
    breakoutDistance: 'Breakout trigger distance',
    shortlistTitle: 'Active Watchlist',
    stocksSuffix: 'Stocks',
    shortlistDesc: 'ATM Option signals, intraday spot targets, and key trigger levels.',
    niftyFilter: 'Market Bias',
  },
  subscriptionPage: {
    activeStatus: 'Active',
    expiredStatus: 'Expired · Renewal Required',
    pendingPlanStatus: 'Approved · Select a Plan',
    renewHeading: 'Renew Your Subscription',
    activePlanHeading: 'Active Subscription',
    choosePlanHeading: 'Choose Your Subscription Plan',
    startedLabel: 'Started',
    expiresLabel: 'Expires',
    openScanner: 'Open Scanner Terminal',
    oneMonthLabel: '1 Calendar Month',
    threeMonthsBestValue: '3 Calendar Months · Best Value',
    currentPlan: 'Current Plan',
    startDate: 'Start Date',
    expiryDate: 'Expiry Date',
    managedByAdmin: 'Active plan managed by Administrator.',
    contactAdminUpgrade: 'Contact Admin to upgrade or extend validity.',
    myBrokerApiTitle: 'My Broker API Details',
    encryptedStorageNote: 'Encrypted per-subscriber storage',
    verifiedReady: 'Verified & Ready',
    attentionNeeded: 'Verification Attention Needed',
    savedSecurely: 'Saved Securely',
    notConfigured: 'Not Configured',
    updateApiDetails: 'Update API Details',
  },
  performance: {
    title: 'My Trading Performance',
    exportCsv: 'Export CSV',
    exporting: 'Exporting...',
    allFilter: 'All',
    searchPlaceholder: 'Search stock symbol or name...',
    noTradesYet: 'No trading records found for your account yet.',
  },
  fo: {
    heading: 'Automated NSE F&O Trading',
    subheading: 'NIFTY · BANK NIFTY · F&O Stocks CE/PE Signals',
    squareOffAll: 'Square Off All',
    totalTrades: 'Total Trades',
    openNow: 'open',
    targetHits: 'Target Hits',
    slHits: 'SL Hits',
    recoveryAmount: 'Recovery Amount',
    remainingTrades: 'Remaining Trades',
    liveNetPnl: 'Live Net P&L',
    dailyLossCap: 'Daily Loss Limit',
    squareOffStatus: 'Square-Off',
    openPositionsTitle: 'Open Intraday Positions',
    signalsTitle: 'Valid Strategy CE / PE Signals',
  },
};

const HI_TRANSLATIONS: SubscriberTranslations = {
  languageName: 'हिन्दी',
  common: {
    language: 'भाषा',
    changeLanguage: 'भाषा बदलें',
    chooseLanguageHint: 'यह आपके सब्सक्राइबर डैशबोर्ड, अस्वीकरण और अलर्ट पर तुरंत लागू होता है।',
    logout: 'लॉगआउट',
    signOut: 'साइन आउट',
    done: 'हो गया',
    loadingApp: 'NSE इंट्राडे स्कैनर लोड हो रहा है...',
    verifyingSession: 'सत्र सत्यापित हो रहा है...',
  },
  nav: {
    overview: 'ओवरव्यू',
    signals: 'सिग्नल्स',
    autoBot: 'ऑटो बॉट',
    performance: 'प्रदर्शन',
    paperTrading: 'पेपर ट्रेडिंग',
    pipeline: 'पाइपलाइन',
    myPlan: 'मेरा प्लान',
    renew: 'नवीनीकरण',
    adminConsole: 'एडमिन कंसोल',
  },
  toolbar: {
    simpleView: 'सरल दृश्य',
    fullView: 'पूर्ण दृश्य',
    soundOn: 'साउंड चालू',
    muted: 'म्यूट',
    settings: 'सेटिंग्स',
    refreshLive: 'लाइव रिफ्रेश',
    refreshing: 'रिफ्रेश हो रहा है...',
    daysLeft: 'दिन शेष',
    expiresIn: 'समाप्ति में शेष',
    renewPlan: 'प्लान नवीनीकृत करें',
    footerToolNotice: 'NSE स्मार्ट इंट्राडे स्कैनर · इंट्राडे तकनीकी स्क्रीनिंग टर्मिनल',
    footerDisclaimerNotice: 'केवल सूचनात्मक बाज़ार विश्लेषण उपकरण। निवेश सलाह नहीं।',
  },
  accessGate: {
    portalTitle: 'सब्सक्राइबर एक्सेस पोर्टल',
    heroHeading: 'सब्सक्राइबर मोबाइल एक्सेस',
    heroSubheading:
      'अपनी सदस्यता योजना सत्यापित करने और NSE इंट्राडे स्कैनर का उपयोग करने के लिए एडमिन द्वारा स्वीकृत मोबाइल नंबर दर्ज करें।',
    subscriberTab: 'सब्सक्राइबर एक्सेस',
    formTitle: 'पंजीकृत मोबाइल नंबर दर्ज करें',
    formHint:
      'केवल एडमिन द्वारा स्वीकृत और सक्रिय मोबाइल नंबर ही लॉग इन कर सकते हैं। एक खाते में एक समय में एक ही डिवाइस सक्रिय रह सकता है।',
    mobileLabel: 'पंजीकृत मोबाइल नंबर',
    mobilePlaceholder: '10 अंकों का मोबाइल नंबर दर्ज करें',
    fullNameLabel: 'पूरा नाम',
    optionalTag: '(वैकल्पिक)',
    fullNamePlaceholder: 'आपका नाम',
    verifyButton: 'सत्यापित करें और सब्सक्राइबर पेज खोलें',
    verifyingButton: 'सत्यापन जारी है...',
    recheckButton: 'स्थिति पुनः जांचें',
    enterSubscriberPage: 'सब्सक्राइबर पेज में प्रवेश करें',
    liveWatchHint:
      'लाइव एडमिन अपडेट से जुड़ा है। जैसे ही एडमिन आपका नंबर और प्लान सक्रिय करेगा, यह स्क्रीन स्वतः अपडेट हो जाएगी।',
    step1: '1. मोबाइल दर्ज करें',
    step2: '2. एडमिन स्वीकृति व प्लान',
    step3: '3. सब्सक्राइबर एक्सेस',
    plansHeading: 'सब्सक्रिप्शन प्लान',
    plansSubheading: 'मोबाइल स्वीकृति के बाद एडमिन द्वारा आवंटित',
    recommended: 'अनुशंसित',
    oneMonthValidity: '1 कैलेंडर माह की वैधता',
    threeMonthsValidity: '3 कैलेंडर माह की वैधता',
    plansFooterNote:
      'एक्सेस के लिए एडमिन-सत्यापित मोबाइल नंबर और सक्रिय सब्सक्रिप्शन प्लान आवश्यक है। नवीनीकरण के लिए एडमिन से संपर्क करें।',
    notApprovedMsg: 'आपका मोबाइल नंबर स्वीकृत नहीं है। कृपया एडमिनिस्ट्रेटर से संपर्क करें।',
    expiredMsg: 'आपका सब्सक्रिप्शन समाप्त हो गया है। कृपया नवीनीकरण के लिए एडमिन से संपर्क करें।',
    deactivatedMsg:
      'आपका सब्सक्रिप्शन एडमिनिस्ट्रेटर द्वारा निष्क्रिय कर दिया गया है। सहायता के लिए एडमिन से संपर्क करें।',
    disabledMsg: 'खाता निष्क्रिय है, एडमिन से संपर्क करें',
  },
  disclaimer: {
    title: 'अस्वीकरण – शेयर बाजार ट्रेडिंग (DISCLAIMER)',
    subtitle: 'सब्सक्राइबर्स के लिए महत्वपूर्ण जोखिम प्रकटीकरण',
    mandatoryAcceptance: 'अनिवार्य स्वीकृति',
    versionLabel: 'संस्करण',
    subscriberLabel: 'सब्सक्राइबर',
    signOut: 'साइन आउट',
    loadingText: 'जोखिम प्रकटीकरण शर्तें लोड हो रही हैं...',
    footerNote: 'जिम्मेदारी से ट्रेड करें। अपनी पूंजी की रक्षा करें।',
    checkboxText:
      'मैं सहमत हूँ और अस्वीकरण स्वीकार करता/करती हूँ — मैं पुष्टि करता/करती हूँ कि मैंने Profit Bull सब्सक्राइबर डैशबोर्ड का उपयोग करने से पहले इस अस्वीकरण को पढ़ लिया है, समझ लिया है और स्वीकार कर लिया है।',
    futureLoginNote: 'इस संस्करण को एक बार स्वीकार करने के बाद, भविष्य के लॉगिन सीधे डैशबोर्ड खोलेंगे।',
    agreeAndContinue: 'मैं सहमत हूँ — सब्सक्राइबर डैशबोर्ड खोलें',
    savingAcceptance: 'स्वीकृति सहेजी जा रही है...',
    networkError: 'स्वीकृति सहेजते समय नेटवर्क त्रुटि हुई। कृपया पुनः प्रयास करें।',
    sections: [
      {
        number: 1,
        title: 'कोई गारंटीकृत रिटर्न नहीं',
        content:
          'शेयर बाजार ट्रेडिंग बाजार जोखिमों के अधीन है। Profit Bull किसी भी लाभ, निश्चित रिटर्न या सफल ट्रेड की गारंटी नहीं देता है।',
      },
      {
        number: 2,
        title: 'शैक्षिक और सूचनात्मक उद्देश्य',
        content:
          'सभी स्टॉक सुझाव, ट्रेडिंग सिग्नल, बाजार विश्लेषण, एंट्री मूल्य, स्टॉप-लॉस स्तर और टारगेट मूल्य केवल शैक्षिक और सूचनात्मक उद्देश्यों के लिए प्रदान किए जाते हैं।',
      },
      {
        number: 3,
        title: 'निवेश जोखिम',
        content:
          'इक्विटी, फ्यूचर्स एंड ऑप्शंस (F&O), इंट्राडे और अन्य बाजार उपकरणों में ट्रेडिंग में पर्याप्त वित्तीय जोखिम शामिल है। आप अपनी निवेशित पूंजी का कुछ हिस्सा या पूरा पैसा खो सकते हैं।',
      },
      {
        number: 4,
        title: 'कोई वित्तीय सलाह नहीं',
        content:
          'इस प्लेटफॉर्म के माध्यम से दी गई जानकारी को व्यक्तिगत निवेश सलाह नहीं माना जाना चाहिए। निवेश निर्णय लेने से पहले SEBI-पंजीकृत निवेश सलाहकार से परामर्श लें।',
      },
      {
        number: 5,
        title: 'स्वतंत्र निर्णय',
        content:
          'सब्सक्राइबर अपने ट्रेडिंग और निवेश निर्णयों के लिए स्वयं पूरी तरह जिम्मेदार हैं। हमेशा स्वयं शोध करें और अपनी जोखिम क्षमता का आकलन करें।',
      },
      {
        number: 6,
        title: 'बाजार में उतार-चढ़ाव',
        content:
          'बाजार की स्थितियों, समाचारों, आर्थिक घटनाओं और अन्य कारकों के कारण शेयर की कीमतें तेजी से बदल सकती हैं। वास्तविक निष्पादन मूल्य और रिटर्न प्रदर्शित सिग्नल से भिन्न हो सकते हैं।',
      },
      {
        number: 7,
        title: 'दायित्व की सीमा',
        content:
          'लागू कानून द्वारा अनुमत सीमा तक, प्लेटफॉर्म पर दी गई जानकारी या सिग्नल के उपयोग से होने वाले किसी भी प्रत्यक्ष या अप्रत्यक्ष वित्तीय नुकसान के लिए Profit Bull, इसके मालिक, एडमिन, कर्मचारी या संबद्ध व्यक्ति जिम्मेदार नहीं होंगे।',
      },
      {
        number: 8,
        title: 'सब्सक्रिप्शन शुल्क',
        content:
          'सब्सक्रिप्शन शुल्क प्लेटफॉर्म की सुविधाओं और सेवाओं तक पहुंच के लिए शुल्क है। सब्सक्रिप्शन शुल्क का भुगतान लाभ या रिटर्न की गारंटी नहीं देता है।',
      },
      {
        number: 9,
        title: 'ट्रेडिंग नुकसान के विरुद्ध कोई रिफंड नहीं',
        content:
          'सब्सक्राइबर ट्रेडिंग गतिविधियों के माध्यम से हुए नुकसान के लिए मुआवजे या रिफंड का दावा नहीं कर सकते हैं।',
      },
      {
        number: 10,
        title: 'अस्वीकरण की स्वीकृति',
        content:
          'Profit Bull प्लेटफॉर्म का उपयोग करके या उस तक पहुंच प्राप्त करके, सब्सक्राइबर स्वीकार करते हैं कि उन्होंने इस अस्वीकरण को पढ़ा, समझा और स्वीकार किया है।',
      },
    ],
  },
  settingsModal: {
    title: 'स्कैनर और अलर्ट सेटिंग्स',
    subtitle: 'डिस्प्ले भाषा, अलर्ट मोड, ऑडियो फ़ीडबैक और मार्केट रीप्ले कॉन्फ़िगर करें।',
    displayLanguageTitle: 'प्रदर्शन भाषा (Language)',
    displayLanguageSubtitle: 'सब्सक्राइबर स्क्रीन और जोखिम अस्वीकरण के लिए अपनी पसंदीदा भाषा चुनें',
    audioNotificationsHeading: 'अलर्ट ऑडियो और सूचनाएं',
    audioSynthesizerTitle: 'ऑडियो अलर्ट सिंथेसाइज़र',
    audioSynthesizerDesc: 'Buy Call और Buy Put ब्रेकआउट के लिए अलग ध्वनि',
    hapticTitle: 'मोबाइल वाइब्रेशन अलर्ट',
    hapticDesc: 'कीमत ब्रेकआउट स्तर पार करने पर वाइब्रेशन अलर्ट',
    pushTitle: 'ब्राउज़र पुश अलर्ट',
    pushDesc: 'ब्राउज़र टैब बैकग्राउंड में होने पर सूचना भेजें',
    pushEnabled: 'सक्रिय',
    pushAllow: 'अनुमति दें',
    breakoutModeHeading: 'ब्रेकआउट पहचान मोड',
    ltpInstantTitle: '1. तुरंत LTP',
    ltpInstantDesc: 'लाइव LTP ब्रेकआउट स्तर पार करते ही तुरंत अलर्ट।',
    candleCloseTitle: '2. 1-मिनट कैंडल क्लोज़',
    candleCloseDesc: 'रेफरेंस स्तर के बाहर 1-मिनट कैंडल बंद होने की पुष्टि करता है।',
    sessionFeedHeading: 'सेशन फ़ीड मोड',
    marketClockSource: 'मार्केट क्लॉक स्रोत',
    liveIst: 'लाइव IST',
    replay: 'रीप्ले',
    provider: 'प्रदाता',
    feedType: 'फ़ीड प्रकार',
    latency: 'विलंबता (Latency)',
    approvedSubscriber: 'स्वीकृत सब्सक्राइबर',
    administrator: 'एडमिनिस्ट्रेटर',
  },
  marketOverview: {
    liveNseSession: 'लाइव NSE सत्र',
    momentumFeed: 'दैनिक F&O मोमेंटम फ़ीड',
    replayLabel: 'सिमुलेशन रीप्ले',
    updated: 'अपडेटेड',
    niftyIndex: 'निफ्टी 50 इंडेक्स',
    pts: 'अंक',
    marketDirection: 'बाज़ार की दिशा',
    bullishWatchlist: 'लॉन्ग और शॉर्ट वॉचलिस्ट सक्रिय',
    bearishWatchlist: 'केवल बेयरिश शॉर्ट वॉचलिस्ट',
    clearancePending: 'मूल्यांकन जारी',
    candle915: 'सत्र संकेत',
    volumeSentiment: 'वॉल्यूम सेंटीमेंट',
    dominantSide: 'प्रमुख पक्ष',
    scannerStage: 'सिग्नल स्थिति',
    activeScan: 'सक्रिय फ़ीड',
    preLockScan: 'तैयार हो रहा है',
    waiting920: 'प्रतीक्षारत',
    allFiltersActive: 'लाइव सिग्नल निगरानी सक्रिय',
    locksAt925: 'सिग्नल शीघ्र अनलॉक होंगे',
    volumeFlowHeading: 'गेनर्स बनाम लूज़र्स वॉल्यूम प्रवाह',
    gainers: 'गेनर्स',
    losers: 'लूज़र्स',
    showBar: 'बार दिखाएं',
    hideBar: 'बार छिपाएं',
    candleFormingNotice:
      'बाज़ार ओपनिंग सत्र: दिशा स्थिर होते ही वॉचलिस्ट और लाइव ब्रेकआउट अलर्ट स्वतः अनलॉक हो जाएंगे।',
    redCandleNotice:
      'बेयरिश बाज़ार संकेत सक्रिय: इंडेक्स के दबाव के अनुरूप बेयरिश अवसर दिखाए जा रहे हैं।',
    dojiCandleNotice:
      'तटस्थ बाज़ार सत्र: इंडेक्स ओपन के पास है। रेंज टूटने पर दिशा अपडेट होगी।',
  },
  signalsAndLists: {
    breakoutSignalsTitle: 'ब्रेकआउट सिग्नल्स',
    activeSuffix: 'सक्रिय',
    breakoutSignalsDesc:
      'जब लाइव कीमत Call ब्रेकआउट स्तर के ऊपर या Put ब्रेकडाउन स्तर के नीचे जाती है तब ट्रिगर होता है।',
    ltpInstant: 'तुरंत LTP',
    candleClose: '1-मिनट कैंडल क्लोज़',
    testCall: 'टेस्ट कॉल',
    testPut: 'टेस्ट पुट',
    clearLog: 'लॉग साफ़ करें',
    monitoringHeading: 'सक्रिय ब्रेकआउट की निगरानी जारी है',
    monitoringDesc:
      'ट्रिगर स्तर पार होते ही सक्रिय F&O ब्रेकआउट कार्ड और ऑडियो अलर्ट स्वतः यहाँ दिखाई देंगे।',
    topBullishTitle: 'शीर्ष 2 बुलिश स्टॉक्स',
    topBullishSub: 'शीर्ष मोमेंटम वॉचलिस्ट',
    longWatchlist: 'लॉन्ग वॉचलिस्ट',
    topBearishTitle: 'शीर्ष 2 बेयरिश स्टॉक्स',
    topBearishSub: 'शीर्ष मोमेंटम वॉचलिस्ट',
    shortWatchlist: 'शॉर्ट वॉचलिस्ट',
    noBullishStocks: 'अभी कोई सक्रिय बुलिश पिक नहीं है। मोमेंटम बनते ही अवसर स्वतः दिखाई देंगे।',
    noBearishStocks: 'अभी कोई सक्रिय बेयरिश पिक नहीं है। मोमेंटम बनते ही अवसर स्वतः दिखाई देंगे।',
    refHigh: 'ब्रेकआउट स्तर',
    refLow: 'ब्रेकडाउन स्तर',
    oiSpurt: 'OI उछाल',
    volume: 'वॉल्यूम',
    breakoutDistance: 'ब्रेकआउट ट्रिगर दूरी',
    shortlistTitle: 'सक्रिय वॉचलिस्ट',
    stocksSuffix: 'स्टॉक्स',
    shortlistDesc: 'ATM ऑप्शन सिग्नल, इंट्राडे स्पॉट टारगेट और प्रमुख ट्रिगर स्तर।',
    niftyFilter: 'बाज़ार रुख',
  },
  subscriptionPage: {
    activeStatus: 'सक्रिय',
    expiredStatus: 'समाप्त · नवीनीकरण आवश्यक',
    pendingPlanStatus: 'स्वीकृत · प्लान चुनें',
    renewHeading: 'अपना सब्सक्रिप्शन नवीनीकृत करें',
    activePlanHeading: 'सक्रिय सब्सक्रिप्शन',
    choosePlanHeading: 'अपना सब्सक्रिप्शन प्लान चुनें',
    startedLabel: 'प्रारंभ तिथि',
    expiresLabel: 'समाप्ति तिथि',
    openScanner: 'स्कैनर टर्मिनल खोलें',
    oneMonthLabel: '1 कैलेंडर माह',
    threeMonthsBestValue: '3 कैलेंडर माह · सर्वश्रेष्ठ मूल्य',
    currentPlan: 'वर्तमान प्लान',
    startDate: 'प्रारंभ तिथि',
    expiryDate: 'समाप्ति तिथि',
    managedByAdmin: 'सक्रिय प्लान एडमिनिस्ट्रेटर द्वारा प्रबंधित है।',
    contactAdminUpgrade: 'प्लान अपग्रेड या बढ़ाने के लिए एडमिन से संपर्क करें।',
    myBrokerApiTitle: 'मेरा ब्रोकर API विवरण',
    encryptedStorageNote: 'एन्क्रिप्टेड व्यक्तिगत सब्सक्राइबर संग्रहण',
    verifiedReady: 'सत्यापित और तैयार',
    attentionNeeded: 'सत्यापन आवश्यक',
    savedSecurely: 'सुरक्षित रूप से सहेजा गया',
    notConfigured: 'सेटअप नहीं किया गया',
    updateApiDetails: 'API विवरण अपडेट करें',
  },
  performance: {
    title: 'मेरा ट्रेडिंग प्रदर्शन',
    exportCsv: 'CSV डाउनलोड',
    exporting: 'डाउनलोड हो रहा है...',
    allFilter: 'सभी',
    searchPlaceholder: 'स्टॉक सिंबल या नाम खोजें...',
    noTradesYet: 'आपके खाते के लिए अभी तक कोई ट्रेडिंग रिकॉर्ड नहीं मिला।',
  },
  fo: {
    heading: 'स्वचालित NSE F&O ट्रेडिंग',
    subheading: 'NIFTY · BANK NIFTY · F&O स्टॉक्स CE/PE सिग्नल्स',
    squareOffAll: 'सभी स्क्वेयर ऑफ करें',
    totalTrades: 'कुल ट्रेड',
    openNow: 'खुले',
    targetHits: 'टारगेट हिट',
    slHits: 'SL हिट',
    recoveryAmount: 'रिकवरी राशि',
    remainingTrades: 'शेष ट्रेड',
    liveNetPnl: 'लाइव नेट P&L',
    dailyLossCap: 'दैनिक लॉस सीमा',
    squareOffStatus: 'स्क्वेयर-ऑफ',
    openPositionsTitle: 'खुली इंट्राडे पोज़िशन',
    signalsTitle: 'वैध रणनीति CE / PE सिग्नल्स',
  },
};

const MR_TRANSLATIONS: SubscriberTranslations = {
  languageName: 'मराठी',
  common: {
    language: 'भाषा',
    changeLanguage: 'भाषा बदला',
    chooseLanguageHint: 'हे तुमच्या सबस्क्राइबर डॅशबोर्ड, डिस्क्लेमर आणि अलर्टवर लगेच लागू होते.',
    logout: 'लॉगआउट',
    signOut: 'साइन आउट',
    done: 'पूर्ण झाले',
    loadingApp: 'NSE इंट्राडे स्कॅनर लोड होत आहे...',
    verifyingSession: 'सत्र तपासले जात आहे...',
  },
  nav: {
    overview: 'ओव्हरव्ह्यू',
    signals: 'सिग्नल्स',
    autoBot: 'ऑटो बॉट',
    performance: 'कामगिरी',
    paperTrading: 'पेपर ट्रेडिंग',
    pipeline: 'पाइपलाइन',
    myPlan: 'माझा प्लॅन',
    renew: 'नूतनीकरण',
    adminConsole: 'ॲडमिन कंसोल',
  },
  toolbar: {
    simpleView: 'सोपे दृश्य',
    fullView: 'पूर्ण दृश्य',
    soundOn: 'आवाज चालू',
    muted: 'म्यूट',
    settings: 'सेटिंग्ज',
    refreshLive: 'लाइव्ह रिफ्रेश',
    refreshing: 'रिफ्रेश होत आहे...',
    daysLeft: 'दिवस शिल्लक',
    expiresIn: 'मुदत समाप्तीस',
    renewPlan: 'प्लॅन नूतनीकरण',
    footerToolNotice: 'NSE स्मार्ट इंट्राडे स्कॅनर · इंट्राडे तांत्रिक स्क्रीनिंग टर्मिनल',
    footerDisclaimerNotice: 'केवळ माहितीपूर्ण बाजार विश्लेषण साधन. गुंतवणूक सल्ला नाही.',
  },
  accessGate: {
    portalTitle: 'सबस्क्राइबर प्रवेश पोर्टल',
    heroHeading: 'सबस्क्राइबर मोबाईल प्रवेश',
    heroSubheading:
      'तुमची सदस्यता योजना तपासण्यासाठी आणि NSE इंट्राडे स्कॅनर वापरण्यासाठी ॲडमिनने मंजूर केलेला मोबाईल नंबर टाका.',
    subscriberTab: 'सबस्क्राइबर प्रवेश',
    formTitle: 'नोंदणीकृत मोबाईल नंबर टाका',
    formHint:
      'फक्त ॲडमिनने मंजूर केलेले आणि सक्रिय मोबाईल नंबरच लॉगिन करू शकतात. एका खात्यावर एका वेळी फक्त एक डिव्हाइस सक्रिय राहू शकते.',
    mobileLabel: 'नोंदणीकृत मोबाईल नंबर',
    mobilePlaceholder: '10 अंकी मोबाईल नंबर टाका',
    fullNameLabel: 'पूर्ण नाव',
    optionalTag: '(ऐच्छिक)',
    fullNamePlaceholder: 'तुमचे नाव',
    verifyButton: 'तपासा आणि सबस्क्राइबर पेज उघडा',
    verifyingButton: 'तपासणी सुरू आहे...',
    recheckButton: 'स्थिती पुन्हा तपासा',
    enterSubscriberPage: 'सबस्क्राइबर पेजवर जा',
    liveWatchHint:
      'लाइव्ह ॲडमिन अपडेटशी जोडलेले आहे. ॲडमिनने मंजुरी व प्लॅन सक्रिय करताच ही स्क्रीन आपोआप अपडेट होईल.',
    step1: '1. मोबाईल टाका',
    step2: '2. ॲडमिन मंजुरी व प्लॅन',
    step3: '3. सबस्क्राइबर प्रवेश',
    plansHeading: 'सदस्यता योजना',
    plansSubheading: 'मोबाईल मंजुरीनंतर ॲडमिनद्वारे सक्रिय',
    recommended: 'शिफारस केलेले',
    oneMonthValidity: '1 कॅलेंडर महिना वैधता',
    threeMonthsValidity: '3 कॅलेंडर महिने वैधता',
    plansFooterNote:
      'प्रवेशासाठी ॲडमिन-मंजूर मोबाईल नंबर आणि सक्रिय सदस्यता योजना आवश्यक आहे. नूतनीकरणासाठी ॲडमिनशी संपर्क साधा.',
    notApprovedMsg: 'तुमचा मोबाईल नंबर मंजूर नाही. कृपया ॲडमिनिस्ट्रेटरशी संपर्क साधा.',
    expiredMsg: 'तुमची सदस्यता कालबाह्य झाली आहे. नूतनीकरणासाठी कृपया ॲडमिनशी संपर्क साधा.',
    deactivatedMsg:
      'तुमची सदस्यता ॲडमिनिस्ट्रेटरने निष्क्रिय केली आहे. मदतीसाठी कृपया ॲडमिनशी संपर्क साधा.',
    disabledMsg: 'खाते बंद आहे, ॲडमिनशी संपर्क साधा',
  },
  disclaimer: {
    title: 'अस्वीकरण – शेअर बाजार ट्रेडिंग (DISCLAIMER)',
    subtitle: 'सबस्क्राइबर्ससाठी महत्त्वाचे जोखीम प्रकटीकरण',
    mandatoryAcceptance: 'अनिवार्य स्वीकृती',
    versionLabel: 'आवृत्ती',
    subscriberLabel: 'सबस्क्राइबर',
    signOut: 'साइन आउट',
    loadingText: 'जोखीम प्रकटीकरण अटी लोड होत आहेत...',
    footerNote: 'जबाबदारीने ट्रेड करा. आपल्या भांडवलाचे संरक्षण करा.',
    checkboxText:
      'मी सहमत आहे आणि अस्वीकरण स्वीकारतो/स्वीकारते — Profit Bull सबस्क्राइबर डॅशबोर्ड वापरण्यापूर्वी मी हे अस्वीकरण वाचले आहे, समजून घेतले आहे आणि स्वीकारले आहे.',
    futureLoginNote: 'या आवृत्तीसाठी एकदा स्वीकृती दिल्यानंतर पुढील लॉगिन थेट डॅशबोर्ड उघडतील.',
    agreeAndContinue: 'मी सहमत आहे — सबस्क्राइबर डॅशबोर्ड उघडा',
    savingAcceptance: 'स्वीकृती जतन होत आहे...',
    networkError: 'स्वीकृती जतन करताना नेटवर्क त्रुटी आली. कृपया पुन्हा प्रयत्न करा.',
    sections: [
      {
        number: 1,
        title: 'हमी परतावा नाही',
        content:
          'शेअर बाजार ट्रेडिंगमध्ये बाजार जोखीम असते. Profit Bull कोणत्याही नफ्याची, निश्चित परताव्याची किंवा यशस्वी ट्रेडची हमी देत नाही.',
      },
      {
        number: 2,
        title: 'शैक्षणिक आणि माहितीपूर्ण उद्देश',
        content:
          'सर्व स्टॉक शिफारसी, ट्रेडिंग सिग्नल, बाजार विश्लेषण, एंट्री किंमत, स्टॉप-लॉस पातळी आणि टार्गेट किंमती केवळ शैक्षणिक व माहितीपूर्ण उद्देशाने दिल्या जातात.',
      },
      {
        number: 3,
        title: 'गुंतवणूक जोखीम',
        content:
          'इक्विटी, फ्युचर्स अँड ऑप्शन्स (F&O), इंट्राडे आणि इतर बाजार साधनांमध्ये ट्रेडिंग करताना मोठी आर्थिक जोखीम असते. तुमचे काही किंवा संपूर्ण भांडवल गमावले जाऊ शकते.',
      },
      {
        number: 4,
        title: 'आर्थिक सल्ला नाही',
        content:
          'या प्लॅटफॉर्मवर दिलेली माहिती वैयक्तिक गुंतवणूक सल्ला समजू नये. गुंतवणूक निर्णय घेण्यापूर्वी SEBI-नोंदणीकृत गुंतवणूक सल्लागाराचा सल्ला घ्या.',
      },
      {
        number: 5,
        title: 'स्वतंत्र निर्णय',
        content:
          'सबस्क्राइबर्स त्यांच्या ट्रेडिंग आणि गुंतवणूक निर्णयांसाठी स्वतः पूर्णपणे जबाबदार आहेत. नेहमी स्वतः अभ्यास करा आणि तुमची जोखीम क्षमता तपासा.',
      },
      {
        number: 6,
        title: 'बाजारातील चढ-उतार',
        content:
          'बाजाराची स्थिती, बातम्या, आर्थिक घटना आणि इतर घटकांमुळे शेअरच्या किंमती वेगाने बदलू शकतात. प्रत्यक्ष अंमलबजावणी किंमत आणि परतावा दिसणाऱ्या सिग्नलपेक्षा वेगळा असू शकतो.',
      },
      {
        number: 7,
        title: 'दायित्वाची मर्यादा',
        content:
          'लागू कायद्याने परवानगी दिलेल्या मर्यादेपर्यंत, प्लॅटफॉर्मवरील माहिती किंवा सिग्नल वापरल्यामुळे होणाऱ्या कोणत्याही प्रत्यक्ष किंवा अप्रत्यक्ष आर्थिक नुकसानीस Profit Bull, त्याचे मालक, ॲडमिन, कर्मचारी जबाबदार राहणार नाहीत.',
      },
      {
        number: 8,
        title: 'सदस्यता शुल्क',
        content:
          'सदस्यता शुल्क हे प्लॅटफॉर्मची वैशिष्ट्ये आणि सेवा वापरण्यासाठीचे शुल्क आहे. सदस्यता शुल्क भरल्यास नफा किंवा परताव्याची हमी मिळत नाही.',
      },
      {
        number: 9,
        title: 'ट्रेडिंग नुकसानीवर परतावा नाही',
        content:
          'ट्रेडिंग दरम्यान झालेल्या नुकसानीसाठी सबस्क्राइबर्स नुकसानभरपाई किंवा शुल्क परताव्याचा दावा करू शकत नाहीत.',
      },
      {
        number: 10,
        title: 'अस्वीकरणाची स्वीकृती',
        content:
          'Profit Bull प्लॅटफॉर्म वापरून किंवा प्रवेश करून, सबस्क्राइबर्स मान्य करतात की त्यांनी हे अस्वीकरण वाचले, समजून घेतले आणि स्वीकारले आहे.',
      },
    ],
  },
  settingsModal: {
    title: 'स्कॅनर आणि अलर्ट सेटिंग्ज',
    subtitle: 'भाषा, अलर्ट मोड, ऑडिओ सूचना आणि मार्केट रीप्ले सेट करा.',
    displayLanguageTitle: 'प्रदर्शन भाषा (Language)',
    displayLanguageSubtitle: 'सबस्क्राइबर स्क्रीन आणि डिस्क्लेमरसाठी तुमची आवडती भाषा निवडा',
    audioNotificationsHeading: 'अलर्ट आवाज व सूचना',
    audioSynthesizerTitle: 'ऑडिओ अलर्ट सिंथेसायझर',
    audioSynthesizerDesc: 'Buy Call आणि Buy Put ब्रेकआउटसाठी स्वतंत्र आवाज',
    hapticTitle: 'मोबाईल व्हायब्रेशन अलर्ट',
    hapticDesc: 'किंमत ब्रेकआउट पातळी ओलांडल्यास व्हायब्रेशन',
    pushTitle: 'ब्राउझर पुश सूचना',
    pushDesc: 'टॅब बॅकग्राउंडमध्ये असताना सूचना द्या',
    pushEnabled: 'सक्रिय',
    pushAllow: 'परवानगी द्या',
    breakoutModeHeading: 'ब्रेकआउट शोध पद्धत',
    ltpInstantTitle: '1. त्वरित LTP',
    ltpInstantDesc: 'लाइव्ह LTP ब्रेकआउट पातळी ओलांडताच त्वरित अलर्ट.',
    candleCloseTitle: '2. 1-मिनिट कॅन्डल क्लोज',
    candleCloseDesc: 'रेफरन्स पातळीच्या बाहेर 1-मिनिट कॅन्डल बंद होण्याची पुष्टी.',
    sessionFeedHeading: 'सेशन फीड मोड',
    marketClockSource: 'मार्केट घड्याळ स्रोत',
    liveIst: 'लाइव्ह IST',
    replay: 'रीप्ले',
    provider: 'प्रदाता',
    feedType: 'फीड प्रकार',
    latency: 'लेटन्सी',
    approvedSubscriber: 'मंजूर सबस्क्राइबर',
    administrator: 'ॲडमिनिस्ट्रेटर',
  },
  marketOverview: {
    liveNseSession: 'लाइव्ह NSE सत्र',
    momentumFeed: 'दैनिक F&O मोमेंटम फीड',
    replayLabel: 'सिम्युलेशन रीप्ले',
    updated: 'अपडेटेड',
    niftyIndex: 'निफ्टी 50 निर्देशांक',
    pts: 'अंक',
    marketDirection: 'बाजाराची दिशा',
    bullishWatchlist: 'लॉन्ग आणि शॉर्ट वॉचलिस्ट सक्रिय',
    bearishWatchlist: 'फक्त बेयरिश शॉर्ट वॉचलिस्ट',
    clearancePending: 'मूल्यांकन सुरू आहे',
    candle915: 'सत्र सिग्नल',
    volumeSentiment: 'व्हॉल्यूम भावना',
    dominantSide: 'प्रमुख बाजू',
    scannerStage: 'सिग्नल स्थिती',
    activeScan: 'लाइव्ह फीड',
    preLockScan: 'तयार होत आहे',
    waiting920: 'प्रतीक्षेत',
    allFiltersActive: 'लाइव्ह सिग्नल निरीक्षण सक्रिय',
    locksAt925: 'सिग्नल्स लवकरच सुरू होतील',
    volumeFlowHeading: 'गेनर्स विरुद्ध लूझर्स व्हॉल्यूम प्रवाह',
    gainers: 'गेनर्स',
    losers: 'लूझर्स',
    showBar: 'बार दाखवा',
    hideBar: 'बार लपवा',
    candleFormingNotice:
      'बाजार ओपनिंग सत्र: बाजाराची दिशा स्थिर होताच वॉचलिस्ट आणि ब्रेकआउट अलर्ट आपोआप सुरू होतील.',
    redCandleNotice:
      'बेयरिश बाजार कल सक्रिय: निर्देशांकाच्या दबावानुसार बेयरिश संधी प्राधान्याने दाखवल्या आहेत.',
    dojiCandleNotice:
      'तटस्थ बाजार सत्र: निर्देशांक ओपनजवळ आहे. रेंज तुटल्यावर दिशा अपडेट होईल.',
  },
  signalsAndLists: {
    breakoutSignalsTitle: 'ब्रेकआउट सिग्नल्स',
    activeSuffix: 'सक्रिय',
    breakoutSignalsDesc:
      'किंमत Call ब्रेकआउट पातळीच्या वर किंवा Put ब्रेकडाउन पातळीच्या खाली गेल्यास ट्रिगर होते.',
    ltpInstant: 'त्वरित LTP',
    candleClose: '1-मिनिट कॅन्डल क्लोज',
    testCall: 'टेस्ट कॉल',
    testPut: 'टेस्ट पुट',
    clearLog: 'लॉग साफ करा',
    monitoringHeading: 'सक्रिय ब्रेकआउटची तपासणी सुरू आहे',
    monitoringDesc:
      'ट्रिगर पातळी ओलांडताच सक्रिय F&O ब्रेकआउट कार्ड व ऑडिओ अलर्ट येथे आपोआप दिसतील.',
    topBullishTitle: 'टॉप 2 बुलिश स्टॉक्स',
    topBullishSub: 'प्रमुख मोमेंटम वॉचलिस्ट',
    longWatchlist: 'लॉन्ग वॉचलिस्ट',
    topBearishTitle: 'टॉप 2 बेयरिश स्टॉक्स',
    topBearishSub: 'प्रमुख मोमेंटम वॉचलिस्ट',
    shortWatchlist: 'शॉर्ट वॉचलिस्ट',
    noBullishStocks: 'सध्या कोणतेही सक्रिय बुलिश पिक्स नाहीत. मोमेंटम जुळताच संधी आपोआप दिसतील.',
    noBearishStocks: 'सध्या कोणतेही सक्रिय बेयरिश पिक्स नाहीत. मोमेंटम जुळताच संधी आपोआप दिसतील.',
    refHigh: 'ब्रेकआउट पातळी',
    refLow: 'ब्रेकडाउन पातळी',
    oiSpurt: 'OI वाढ',
    volume: 'व्हॉल्यूम',
    breakoutDistance: 'ब्रेकआउट ट्रिगर अंतर',
    shortlistTitle: 'सक्रिय वॉचलिस्ट',
    stocksSuffix: 'स्टॉक्स',
    shortlistDesc: 'ATM ऑप्शन सिग्नल्स, इंट्राडे स्पॉट टार्गेट आणि प्रमुख ट्रिगर पातळी.',
    niftyFilter: 'बाजार कल',
  },
  subscriptionPage: {
    activeStatus: 'सक्रिय',
    expiredStatus: 'कालबाह्य · नूतनीकरण आवश्यक',
    pendingPlanStatus: 'मंजूर · प्लॅन निवडा',
    renewHeading: 'सदस्यता नूतनीकरण करा',
    activePlanHeading: 'सक्रिय सदस्यता',
    choosePlanHeading: 'तुमचा प्लॅन निवडा',
    startedLabel: 'सुरुवात तारीख',
    expiresLabel: 'समाप्ती तारीख',
    openScanner: 'स्कॅनर टर्मिनल उघडा',
    oneMonthLabel: '1 कॅलेंडर महिना',
    threeMonthsBestValue: '3 कॅलेंडर महिने · सर्वोत्तम मूल्य',
    currentPlan: 'सध्याचा प्लॅन',
    startDate: 'सुरुवात तारीख',
    expiryDate: 'समाप्ती तारीख',
    managedByAdmin: 'सक्रिय प्लॅन ॲडमिनद्वारे व्यवस्थापित आहे.',
    contactAdminUpgrade: 'प्लॅन वाढवण्यासाठी ॲडमिनशी संपर्क साधा.',
    myBrokerApiTitle: 'माझे ब्रोकर API तपशील',
    encryptedStorageNote: 'एन्क्रिप्टेड वैयक्तिक सबस्क्राइबर स्टोरेज',
    verifiedReady: 'पडताळलेले व तयार',
    attentionNeeded: 'पडताळणी आवश्यक',
    savedSecurely: 'सुरक्षित जतन केलेले',
    notConfigured: 'सेटअप केलेले नाही',
    updateApiDetails: 'API तपशील अपडेट करा',
  },
  performance: {
    title: 'माझी ट्रेडिंग कामगिरी',
    exportCsv: 'CSV डाउनलोड',
    exporting: 'डाउनलोड होत आहे...',
    allFilter: 'सर्व',
    searchPlaceholder: 'स्टॉक सिम्बॉल किंवा नाव शोधा...',
    noTradesYet: 'तुमच्या खात्यासाठी अद्याप कोणताही ट्रेडिंग रेकॉर्ड आढळला नाही.',
  },
  fo: {
    heading: 'स्वयंचलित NSE F&O ट्रेडिंग',
    subheading: 'NIFTY · BANK NIFTY · F&O स्टॉक्स CE/PE सिग्नल्स',
    squareOffAll: 'सर्व स्क्वेअर ऑफ करा',
    totalTrades: 'एकूण ट्रेड',
    openNow: 'उघडे',
    targetHits: 'टार्गेट हिट',
    slHits: 'SL हिट',
    recoveryAmount: 'रिकव्हरी रक्कम',
    remainingTrades: 'उरलेले ट्रेड',
    liveNetPnl: 'लाइव्ह नेट P&L',
    dailyLossCap: 'दैनिक तोटा मर्यादा',
    squareOffStatus: 'स्क्वेअर-ऑफ',
    openPositionsTitle: 'उघड्या इंट्राडे पोझिशन्स',
    signalsTitle: 'वैध रणनीती CE / PE सिग्नल्स',
  },
};

const GU_TRANSLATIONS: SubscriberTranslations = {
  languageName: 'ગુજરાતી',
  common: {
    language: 'ભાષા',
    changeLanguage: 'ભાષા બદલો',
    chooseLanguageHint: 'આ તમારા સબ્સ્ક્રાઇબર ડેશબોર્ડ, ડિસ્ક્લેમર અને અલર્ટ પર તરત જ લાગુ થાય છે.',
    logout: 'લૉગઆઉટ',
    signOut: 'સાઇન આઉટ',
    done: 'પૂર્ણ',
    loadingApp: 'NSE ઇન્ટ્રાડે સ્કેનર લોડ થઈ રહ્યું છે...',
    verifyingSession: 'સત્ર ચકાસાઈ રહ્યું છે...',
  },
  nav: {
    overview: 'ઓવરવ્યૂ',
    signals: 'સિગ્નલ્સ',
    autoBot: 'ઓટો બોટ',
    performance: 'પ્રદર્શન',
    paperTrading: 'પેપર ટ્રેડિંગ',
    pipeline: 'પાઇપલાઇન',
    myPlan: 'મારો પ્લાન',
    renew: 'નવીકરણ',
    adminConsole: 'એડમિન કન્સોલ',
  },
  toolbar: {
    simpleView: 'સરળ વ્યૂ',
    fullView: 'પૂર્ણ વ્યૂ',
    soundOn: 'સાઉન્ડ ચાલુ',
    muted: 'મ્યૂટ',
    settings: 'સેટિંગ્સ',
    refreshLive: 'લાઇવ રિફ્રેશ',
    refreshing: 'રિફ્રેશ થઈ રહ્યું છે...',
    daysLeft: 'દિવસ બાકી',
    expiresIn: 'સમાપ્તિમાં બાકી',
    renewPlan: 'પ્લાન રિન્યૂ કરો',
    footerToolNotice: 'NSE સ્માર્ટ ઇન્ટ્રાડે સ્કેનર · ઇન્ટ્રાડે ટેક્નિકલ સ્ક્રીનિંગ ટર્મિનલ',
    footerDisclaimerNotice: 'માત્ર માહિતીપ્રદ બજાર વિશ્લેષણ સાધન. રોકાણ સલાહ નથી.',
  },
  accessGate: {
    portalTitle: 'સબ્સ્ક્રાઇબર એક્સેસ પોર્ટલ',
    heroHeading: 'સબ્સ્ક્રાઇબર મોબાઇલ એક્સેસ',
    heroSubheading:
      'તમારો સબસ્ક્રિપ્શન પ્લાન ચકાસવા અને NSE ઇન્ટ્રાડે સ્કેનર વાપરવા માટે એડમિન દ્વારા મંજૂર મોબાઇલ નંબર દાખલ કરો.',
    subscriberTab: 'સબ્સ્ક્રાઇબર એક્સેસ',
    formTitle: 'નોંધાયેલ મોબાઇલ નંબર દાખલ કરો',
    formHint:
      'ફક્ત એડમિન દ્વારા મંજૂર અને સક્રિય મોબાઇલ નંબરો જ લૉગિન કરી શકે છે. એક એકાઉન્ટ પર એક સમયે એક જ ડિવાઇસ સક્રિય રહી શકે છે.',
    mobileLabel: 'નોંધાયેલ મોબાઇલ નંબર',
    mobilePlaceholder: '10 અંકનો મોબાઇલ નંબર દાખલ કરો',
    fullNameLabel: 'પૂરું નામ',
    optionalTag: '(વૈકલ્પિક)',
    fullNamePlaceholder: 'તમારું નામ',
    verifyButton: 'ચકાસો અને સબ્સ્ક્રાઇબર પેજ ખોલો',
    verifyingButton: 'ચકાસણી ચાલુ છે...',
    recheckButton: 'સ્થિતિ ફરી તપાસો',
    enterSubscriberPage: 'સબ્સ્ક્રાઇબર પેજ પર જાઓ',
    liveWatchHint:
      'લાઇવ એડમિન અપડેટ્સ સાથે જોડાયેલ છે. એડમિન મંજૂરી અને પ્લાન સક્રિય કરે કે તરત જ આ સ્ક્રીન આપમેળે અપડેટ થશે.',
    step1: '1. મોબાઇલ દાખલ કરો',
    step2: '2. એડમિન મંજૂરી અને પ્લાન',
    step3: '3. સબ્સ્ક્રાઇબર એક્સેસ',
    plansHeading: 'સબસ્ક્રિપ્શન પ્લાન',
    plansSubheading: 'મોબાઇલ મંજૂરી પછી એડમિન દ્વારા ફાળવેલ',
    recommended: 'ભલામણ કરેલ',
    oneMonthValidity: '1 કેલેન્ડર મહિનાની માન્યતા',
    threeMonthsValidity: '3 કેલેન્ડર મહિનાની માન્યતા',
    plansFooterNote:
      'એક્સેસ માટે એડમિન-ચકાસાયેલ મોબાઇલ નંબર અને સક્રિય સબસ્ક્રિપ્શન પ્લાન જરૂરી છે. રિન્યૂઅલ માટે એડમિનનો સંપર્ક કરો.',
    notApprovedMsg: 'તમારો મોબાઇલ નંબર મંજૂર નથી. કૃપા કરીને એડમિનિસ્ટ્રેટરનો સંપર્ક કરો.',
    expiredMsg: 'તમારું સબસ્ક્રિપ્શન સમાપ્ત થઈ ગયું છે. કૃપા કરીને રિન્યૂઅલ માટે એડમિનનો સંપર્ક કરો.',
    deactivatedMsg:
      'તમારું સબસ્ક્રિપ્શન એડમિનિસ્ટ્રેટર દ્વારા નિષ્ક્રિય કરવામાં આવ્યું છે. સહાય માટે એડમિનનો સંપર્ક કરો.',
    disabledMsg: 'એકાઉન્ટ નિષ્ક્રિય છે, એડમિનનો સંપર્ક કરો',
  },
  disclaimer: {
    title: 'અસ્વીકરણ – શેર બજાર ટ્રેડિંગ (DISCLAIMER)',
    subtitle: 'સબ્સ્ક્રાઇબર્સ માટે મહત્વપૂર્ણ જોખમ જાહેરાત',
    mandatoryAcceptance: 'ફરજિયાત સ્વીકૃતિ',
    versionLabel: 'આવૃત્તિ',
    subscriberLabel: 'સબ્સ્ક્રાઇબર',
    signOut: 'સાઇન આઉટ',
    loadingText: 'જોખમ જાહેરાતની શરતો લોડ થઈ રહી છે...',
    footerNote: 'જવાબદારીપૂર્વક ટ્રેડ કરો. તમારી મૂડીની રક્ષા કરો.',
    checkboxText:
      'હું સંમત છું અને અસ્વીકરણ સ્વીકારું છું — Profit Bull સબ્સ્ક્રાઇબર ડેશબોર્ડનો ઉપયોગ કરતા પહેલા મેં આ અસ્વીકરણ વાંચ્યું છે, સમજ્યું છે અને સ્વીકાર્યું છે.',
    futureLoginNote: 'આ આવૃત્તિ માટે એકવાર સ્વીકાર્યા પછી, ભવિષ્યના લૉગિન સીધા ડેશબોર્ડ ખોલશે.',
    agreeAndContinue: 'હું સંમત છું — સબ્સ્ક્રાઇબર ડેશબોર્ડ ખોલો',
    savingAcceptance: 'સ્વીકૃતિ સાચવી રહ્યું છે...',
    networkError: 'સ્વીકૃતિ સાચવતી વખતે નેટવર્ક ભૂલ થઈ. કૃપા કરીને ફરી પ્રયાસ કરો.',
    sections: [
      {
        number: 1,
        title: 'કોઈ ખાતરીપૂર્વકનું વળતર નહીં',
        content:
          'શેર બજાર ટ્રેડિંગમાં બજારનું જોખમ સામેલ છે. Profit Bull કોઈ નફો, નિશ્ચિત વળતર કે સફળ ટ્રેડની ખાતરી આપતું નથી.',
      },
      {
        number: 2,
        title: 'શૈક્ષણિક અને માહિતીપ્રદ હેતુ',
        content:
          'તમામ સ્ટોક ભલામણો, ટ્રેડિંગ સિગ્નલ્સ, બજાર વિશ્લેષણ, એન્ટ્રી પ્રાઇસ, સ્ટોપ-લોસ લેવલ અને ટાર્ગેટ પ્રાઇસ માત્ર શૈક્ષણિક અને માહિતીપ્રદ હેતુ માટે આપવામાં આવે છે.',
      },
      {
        number: 3,
        title: 'રોકાણનું જોખમ',
        content:
          'ઇક્વિટી, ફ્યુચર્સ એન્ડ ઓપ્શન્સ (F&O), ઇન્ટ્રાડે અને અન્ય બજાર સાધનોમાં ટ્રેડિંગમાં નોંધપાત્ર નાણાકીય જોખમ રહેલું છે. તમે તમારી રોકેલી મૂડીનો અમુક કે સંપૂર્ણ ભાગ ગુમાવી શકો છો.',
      },
      {
        number: 4,
        title: 'કોઈ નાણાકીય સલાહ નહીં',
        content:
          'આ પ્લેટફોર્મ દ્વારા આપવામાં આવેલી માહિતીને વ્યક્તિગત રોકાણ સલાહ ગણવી જોઈએ નહીં. રોકાણનો નિર્ણય લેતા પહેલા SEBI-રજિસ્ટર્ડ રોકાણ સલાહકારની સલાહ લો.',
      },
      {
        number: 5,
        title: 'સ્વતંત્ર નિર્ણયો',
        content:
          'સબ્સ્ક્રાઇબર્સ તેમના પોતાના ટ્રેડિંગ અને રોકાણ નિર્ણયો માટે સંપૂર્ણપણે જવાબદાર છે. હંમેશા તમારું પોતાનું સંશોધન કરો અને તમારી જોખમ લેવાની ક્ષમતા ચકાસો.',
      },
      {
        number: 6,
        title: 'બજારની અસ્થિરતા',
        content:
          'બજારની પરિસ્થિતિઓ, સમાચાર, આર્થિક ઘટનાઓ અને અન્ય પરિબળોને કારણે સ્ટોકના ભાવ ઝડપથી બદલાઈ શકે છે. વાસ્તવિક એક્ઝિક્યુશન ભાવ અને વળતર દર્શાવેલ સિગ્નલથી અલગ હોઈ શકે છે.',
      },
      {
        number: 7,
        title: 'જવાબદારીની મર્યાદા',
        content:
          'લાગુ કાયદા દ્વારા મંજૂર મર્યાદા સુધી, પ્લેટફોર્મ પર આપવામાં આવેલી માહિતી અથવા સિગ્નલના ઉપયોગથી થતા કોઈપણ પ્રત્યક્ષ કે પરોક્ષ નાણાકીય નુકસાન માટે Profit Bull, તેના માલિકો, એડમિન કે કર્મચારીઓ જવાબદાર રહેશે નહીં.',
      },
      {
        number: 8,
        title: 'સબસ્ક્રિપ્શન ચાર્જ',
        content:
          'સબસ્ક્રિપ્શન ફી એ પ્લેટફોર્મની સુવિધાઓ અને સેવાઓની ઍક્સેસ માટેનો ચાર્જ છે. સબસ્ક્રિપ્શન ફી ચૂકવવાથી નફા કે વળતરની ખાતરી મળતી નથી.',
      },
      {
        number: 9,
        title: 'ટ્રેડિંગ નુકસાન સામે કોઈ રિફંડ નહીં',
        content:
          'ટ્રેડિંગ પ્રવૃત્તિઓ દ્વારા થયેલા કોઈપણ બજાર નુકસાન માટે સબ્સ્ક્રાઇબર્સ વળતર અથવા ફી રિફંડનો દાવો કરી શકશે નહીં.',
      },
      {
        number: 10,
        title: 'અસ્વીકરણની સ્વીકૃતિ',
        content:
          'Profit Bull પ્લેટફોર્મનો ઉપયોગ કરીને સબ્સ્ક્રાઇબર્સ સ્વીકારે છે કે તેમણે આ અસ્વીકરણ વાંચ્યું છે, સમજ્યું છે અને સંમત થયા છે.',
      },
    ],
  },
  settingsModal: {
    title: 'સ્કેનર અને અલર્ટ સેટિંગ્સ',
    subtitle: 'ભાષા, અલર્ટ મોડ, ઓડિયો ફીડબેક અને માર્કેટ રીપ્લે ગોઠવો.',
    displayLanguageTitle: 'ડિસ્પ્લે ભાષા (Language)',
    displayLanguageSubtitle: 'સબ્સ્ક્રાઇબર સ્ક્રીન અને ડિસ્ક્લેમર માટે તમારી પસંદગીની ભાષા પસંદ કરો',
    audioNotificationsHeading: 'અલર્ટ ઓડિયો અને સૂચનાઓ',
    audioSynthesizerTitle: 'ઓડિયો અલર્ટ સિન્થેસાઇઝર',
    audioSynthesizerDesc: 'Buy Call અને Buy Put બ્રેકઆઉટ માટે અલગ અવાજ',
    hapticTitle: 'મોબાઇલ વાઇબ્રેશન અલર્ટ',
    hapticDesc: 'ભાવ બ્રેકઆઉટ લેવલ પાર કરે ત્યારે વાઇબ્રેશન અલર્ટ',
    pushTitle: 'બ્રાઉઝર પુશ અલર્ટ',
    pushDesc: 'ટેબ બેકગ્રાઉન્ડમાં હોય ત્યારે સૂચના આપો',
    pushEnabled: 'સક્રિય',
    pushAllow: 'મંજૂરી આપો',
    breakoutModeHeading: 'બ્રેકઆઉટ ડિટેક્શન મોડ',
    ltpInstantTitle: '1. ત્વરિત LTP',
    ltpInstantDesc: 'લાઇવ LTP બ્રેકઆઉટ લેવલ પાર કરે કે તરત જ ટ્રિગર થાય.',
    candleCloseTitle: '2. 1-મિનિટ કેન્ડલ ક્લોઝ',
    candleCloseDesc: 'રેફરન્સ લેવલની બહાર 1-મિનિટ કેન્ડલ બંધ થવાની પુષ્ટિ કરે.',
    sessionFeedHeading: 'સેશન ફીડ મોડ',
    marketClockSource: 'માર્કેટ ઘડિયાળ સ્ત્રોત',
    liveIst: 'લાઇવ IST',
    replay: 'રીપ્લે',
    provider: 'પ્રદાતા',
    feedType: 'ફીડ પ્રકાર',
    latency: 'લેટન્સી',
    approvedSubscriber: 'મંજૂર સબ્સ્ક્રાઇબર',
    administrator: 'એડમિનિસ્ટ્રેટર',
  },
  marketOverview: {
    liveNseSession: 'લાઇવ NSE સત્ર',
    momentumFeed: 'દૈનિક F&O મોમેન્ટમ ફીડ',
    replayLabel: 'સિમ્યુલેશન રીપ્લે',
    updated: 'અપડેટેડ',
    niftyIndex: 'નિફ્ટી 50 ઇન્ડેક્સ',
    pts: 'પોઇન્ટ્સ',
    marketDirection: 'બજારની દિશા',
    bullishWatchlist: 'લોંગ અને શોર્ટ વોચલિસ્ટ સક્રિય',
    bearishWatchlist: 'ફક્ત બેરિશ શોર્ટ વોચલિસ્ટ',
    clearancePending: 'મૂલ્યાંકન ચાલુ છે',
    candle915: 'સત્ર સિગ્નલ',
    volumeSentiment: 'વોલ્યુમ સેન્ટિમેન્ટ',
    dominantSide: 'મુખ્ય પક્ષ',
    scannerStage: 'સિગ્નલ સ્થિતિ',
    activeScan: 'લાઇવ ફીડ',
    preLockScan: 'તૈયાર થઈ રહ્યું છે',
    waiting920: 'પ્રતીક્ષામાં',
    allFiltersActive: 'લાઇવ સિગ્નલ મોનિટરિંગ સક્રિય',
    locksAt925: 'સિગ્નલ્સ ટૂંક સમયમાં અનલોક થશે',
    volumeFlowHeading: 'ગેનર્સ વિ. લૂઝર્સ વોલ્યુમ પ્રવાહ',
    gainers: 'ગેનર્સ',
    losers: 'લૂઝર્સ',
    showBar: 'બાર બતાવો',
    hideBar: 'બાર છુપાવો',
    candleFormingNotice:
      'બજાર ઓપનિંગ સત્ર: દિશા સ્થિર થતાની સાથે જ વોચલિસ્ટ અને બ્રેકઆઉટ અલર્ટ આપમેળે ખુલશે.',
    redCandleNotice:
      'બેરિશ બજાર વલણ સક્રિય: ઇન્ડેક્સના દબાણ મુજબ બેરિશ તકોને પ્રાધાન્ય આપવામાં આવ્યું છે.',
    dojiCandleNotice:
      'તટસ્થ બજાર સત્ર: ઇન્ડેક્સ ઓપન નજીક છે. રેન્જ તૂટ્યા પછી દિશા અપડેટ થશે.',
  },
  signalsAndLists: {
    breakoutSignalsTitle: 'બ્રેકઆઉટ સિગ્નલ્સ',
    activeSuffix: 'સક્રિય',
    breakoutSignalsDesc:
      'જ્યારે લાઇવ ભાવ Call બ્રેકઆઉટ લેવલથી ઉપર અથવા Put બ્રેકડાઉન લેવલથી નીચે જાય ત્યારે ટ્રિગર થાય છે.',
    ltpInstant: 'ત્વરિત LTP',
    candleClose: '1-મિનિટ કેન્ડલ ક્લોઝ',
    testCall: 'ટેસ્ટ કૉલ',
    testPut: 'ટેસ્ટ પુટ',
    clearLog: 'લૉગ સાફ કરો',
    monitoringHeading: 'સક્રિય બ્રેકઆઉટની દેખરેખ ચાલુ છે',
    monitoringDesc:
      'ટ્રિગર લેવલ તૂટતાની સાથે જ સક્રિય F&O બ્રેકઆઉટ કાર્ડ અને ઓડિયો અલર્ટ અહીં આપમેળે દેખાશે.',
    topBullishTitle: 'ટોપ 2 બુલિશ પિક્સ',
    topBullishSub: 'મુખ્ય મોમેન્ટમ વોચલિસ્ટ',
    longWatchlist: 'લોંગ વોચલિસ્ટ',
    topBearishTitle: 'ટોપ 2 બેરિશ પિક્સ',
    topBearishSub: 'મુખ્ય મોમેન્ટમ વોચલિસ્ટ',
    shortWatchlist: 'શોર્ટ વોચલિસ્ટ',
    noBullishStocks: 'હાલ કોઈ સક્રિય બુલિશ પિક્સ નથી. મોમેન્ટમ મળતા જ તકો આપમેળે દેખાશે.',
    noBearishStocks: 'હાલ કોઈ સક્રિય બેરિશ પિક્સ નથી. મોમેન્ટમ મળતા જ તકો આપમેળે દેખાશે.',
    refHigh: 'બ્રેકઆઉટ લેવલ',
    refLow: 'બ્રેકડાઉન લેવલ',
    oiSpurt: 'OI વધારો',
    volume: 'વોલ્યુમ',
    breakoutDistance: 'બ્રેકઆઉટ ટ્રિગર અંતર',
    shortlistTitle: 'સક્રિય વોચલિસ્ટ',
    stocksSuffix: 'સ્ટોક્સ',
    shortlistDesc: 'ATM ઓપ્શન સિગ્નલ્સ, ઇન્ટ્રાડે સ્પોટ ટાર્ગેટ અને મુખ્ય ટ્રિગર લેવલ.',
    niftyFilter: 'બજાર વલણ',
  },
  subscriptionPage: {
    activeStatus: 'સક્રિય',
    expiredStatus: 'સમાપ્ત · રિન્યૂઅલ જરૂરી',
    pendingPlanStatus: 'મંજૂર · પ્લાન પસંદ કરો',
    renewHeading: 'તમારું સબસ્ક્રિપ્શન રિન્યૂ કરો',
    activePlanHeading: 'સક્રિય સબસ્ક્રિપ્શન',
    choosePlanHeading: 'તમારો સબસ્ક્રિપ્શન પ્લાન પસંદ કરો',
    startedLabel: 'શરૂઆત તારીખ',
    expiresLabel: 'સમાપ્તિ તારીખ',
    openScanner: 'સ્કેનર ટર્મિનલ ખોલો',
    oneMonthLabel: '1 કેલેન્ડર મહિનો',
    threeMonthsBestValue: '3 કેલેન્ડર મહિના · શ્રેષ્ઠ મૂલ્ય',
    currentPlan: 'વર્તમાન પ્લાન',
    startDate: 'શરૂઆત તારીખ',
    expiryDate: 'સમાપ્તિ તારીખ',
    managedByAdmin: 'સક્રિય પ્લાન એડમિન દ્વારા સંચાલિત છે.',
    contactAdminUpgrade: 'પ્લાન અપગ્રેડ કે વધારવા માટે એડમિનનો સંપર્ક કરો.',
    myBrokerApiTitle: 'મારી બ્રોકર API વિગતો',
    encryptedStorageNote: 'એન્ક્રિપ્ટેડ વ્યક્તિગત સબ્સ્ક્રાઇબર સ્ટોરેજ',
    verifiedReady: 'ચકાસાયેલ અને તૈયાર',
    attentionNeeded: 'ચકાસણી જરૂરી',
    savedSecurely: 'સુરક્ષિત રીતે સાચવેલ',
    notConfigured: 'સેટઅપ કરેલ નથી',
    updateApiDetails: 'API વિગતો અપડેટ કરો',
  },
  performance: {
    title: 'મારું ટ્રેડિંગ પ્રદર્શન',
    exportCsv: 'CSV ડાઉનલોડ',
    exporting: 'ડાઉનલોડ થઈ રહ્યું છે...',
    allFilter: 'બધા',
    searchPlaceholder: 'સ્ટોક સિમ્બોલ અથવા નામ શોધો...',
    noTradesYet: 'તમારા એકાઉન્ટ માટે હજુ સુધી કોઈ ટ્રેડિંગ રેકોર્ડ મળ્યો નથી.',
  },
  fo: {
    heading: 'ઓટોમેટેડ NSE F&O ટ્રેડિંગ',
    subheading: 'NIFTY · BANK NIFTY · F&O સ્ટોક્સ CE/PE સિગ્નલ્સ',
    squareOffAll: 'બધા સ્ક્વેર ઓફ કરો',
    totalTrades: 'કુલ ટ્રેડ્સ',
    openNow: 'ઓપન',
    targetHits: 'ટાર્ગેટ હિટ',
    slHits: 'SL હિટ',
    recoveryAmount: 'રિકવરી રકમ',
    remainingTrades: 'બાકી ટ્રેડ્સ',
    liveNetPnl: 'લાઇવ નેટ P&L',
    dailyLossCap: 'દૈનિક નુકસાન મર્યાદા',
    squareOffStatus: 'સ્ક્વેર-ઓફ',
    openPositionsTitle: 'ઓપન ઇન્ટ્રાડે પોઝિશન્સ',
    signalsTitle: 'માન્ય સ્ટ્રેટેજી CE / PE સિગ્નલ્સ',
  },
};

const TA_TRANSLATIONS: SubscriberTranslations = {
  languageName: 'தமிழ்',
  common: {
    language: 'மொழி',
    changeLanguage: 'மொழியை மாற்று',
    chooseLanguageHint: 'இது உங்கள் சந்தாதாரர் டாஷ்போர்டு, பொறுப்புத் துறப்பு மற்றும் எச்சரிக்கைகளில் உடனடியாகப் பொருந்தும்.',
    logout: 'வெளியேறு',
    signOut: 'வெளியேறு',
    done: 'முடிந்தது',
    loadingApp: 'NSE இன்ட்ராடே ஸ்கேனர் ஏற்றப்படுகிறது...',
    verifyingSession: 'அமர்வு சரிபார்க்கப்படுகிறது...',
  },
  nav: {
    overview: 'முகப்பு',
    signals: 'சிக்னல்கள்',
    autoBot: 'ஆட்டோ பாட்',
    paperTrading: 'பேப்பர் டிரேட்',
    performance: 'செயல்திறன்',
    pipeline: 'வடிகட்டி',
    myPlan: 'என் திட்டம்',
    renew: 'புதுப்பி',
    adminConsole: 'நிர்வாகம்',
  },
  toolbar: {
    simpleView: 'எளிய பார்வை',
    fullView: 'முழு பார்வை',
    soundOn: 'ஒலி இயக்கம்',
    muted: 'ஒலி முடக்கம்',
    settings: 'அமைப்புகள்',
    refreshLive: 'புதுப்பி',
    refreshing: 'புதுப்பிக்கிறது...',
    daysLeft: 'நாள் மீதி',
    expiresIn: 'முடிவடைய',
    renewPlan: 'திட்டத்தை புதுப்பி',
    footerToolNotice: 'NSE ஸ்மார்ட் இன்ட்ராடே ஸ்கேனர் · இன்ட்ராடே தொழில்நுட்ப ஆய்வு முனையம்',
    footerDisclaimerNotice: 'தகவல் சார்ந்த சந்தை பகுப்பாய்வு கருவி மட்டுமே. முதலீட்டு ஆலோசனை அல்ல.',
  },
  accessGate: {
    portalTitle: 'சந்தாதாரர் அணுகல் தளம்',
    heroHeading: 'சந்தாதாரர் மொபைல் அணுகல்',
    heroSubheading:
      'உங்கள் சந்தா திட்டத்தைச் சரிபார்த்து NSE இன்ட்ராடே ஸ்கேனரை அணுக நிர்வாகியால் அங்கீகரிக்கப்பட்ட மொபைல் எண்ணை உள்ளிடவும்.',
    subscriberTab: 'சந்தாதாரர் அணுகல்',
    formTitle: 'பதிவுசெய்த மொபைல் எண்ணை உள்ளிடவும்',
    formHint:
      'நிர்வாகியால் அங்கீகரிக்கப்பட்ட செயலில் உள்ள மொபைல் எண்கள் மட்டுமே உள்நுழைய முடியும். ஒரு கணக்கில் ஒரு நேரத்தில் ஒரு சாதனம் மட்டுமே இயங்கும்.',
    mobileLabel: 'பதிவுசெய்த மொபைல் எண்',
    mobilePlaceholder: '10 இலக்க மொபைல் எண்ணை உள்ளிடவும்',
    fullNameLabel: 'முழுப் பெயர்',
    optionalTag: '(விருப்பம்)',
    fullNamePlaceholder: 'உங்கள் பெயர்',
    verifyButton: 'சரிபார்த்து சந்தாதாரர் பக்கத்தைத் திற',
    verifyingButton: 'சரிபார்க்கப்படுகிறது...',
    recheckButton: 'நிலையை மீண்டும் சரிபார்',
    enterSubscriberPage: 'சந்தாதாரர் பக்கத்திற்குச் செல்',
    liveWatchHint:
      'நேரடி நிர்வாகி புதுப்பிப்புகளுடன் இணைக்கப்பட்டுள்ளது. நிர்வாகி உங்கள் எண்ணை அங்கீகரித்தவுடன் இந்தப் பக்கம் தானாகப் புதுப்பிக்கப்படும்.',
    step1: '1. மொபைல் உள்ளீடு',
    step2: '2. நிர்வாகி ஒப்புதல் & திட்டம்',
    step3: '3. சந்தாதாரர் அணுகல்',
    plansHeading: 'சந்தா திட்டங்கள்',
    plansSubheading: 'மொபைல் ஒப்புதலுக்குப் பிறகு நிர்வாகியால் வழங்கப்படும்',
    recommended: 'பரிந்துரைக்கப்பட்டது',
    oneMonthValidity: '1 மாத கால அளவு',
    threeMonthsValidity: '3 மாத கால அளவு',
    plansFooterNote:
      'அணுகலுக்கு நிர்வாகி சரிபார்த்த மொபைல் எண் + செயலில் உள்ள சந்தா திட்டம் தேவை. புதுப்பிக்க நிர்வாகியைத் தொடர்பு கொள்ளவும்.',
    notApprovedMsg: 'உங்கள் மொபைல் எண் அங்கீகரிக்கப்படவில்லை. தயவுசெய்து நிர்வாகியைத் தொடர்பு கொள்ளவும்.',
    expiredMsg: 'உங்கள் சந்தா காலாவதியாகிவிட்டது. புதுப்பிக்க நிர்வாகியைத் தொடர்பு கொள்ளவும்.',
    deactivatedMsg:
      'உங்கள் சந்தா நிர்வாகியால் முடக்கப்பட்டுள்ளது. உதவிக்கு நிர்வாகியைத் தொடர்பு கொள்ளவும்.',
    disabledMsg: 'கணக்கு முடக்கப்பட்டுள்ளது, நிர்வாகியைத் தொடர்பு கொள்ளவும்',
  },
  disclaimer: {
    title: 'பொறுப்புத் துறப்பு – பங்குச் சந்தை வர்த்தகம் (DISCLAIMER)',
    subtitle: 'சந்தாதாரர்களுக்கான முக்கிய அபாய அறிவிப்பு',
    mandatoryAcceptance: 'கட்டாய ஒப்புதல்',
    versionLabel: 'பதிப்பு',
    subscriberLabel: 'சந்தாதாரர்',
    signOut: 'வெளியேறு',
    loadingText: 'அபாய அறிவிப்பு விதிகள் ஏற்றப்படுகின்றன...',
    footerNote: 'பொறுப்புடன் வர்த்தகம் செய்யுங்கள். உங்கள் மூலதனத்தைப் பாதுகாத்திடுங்கள்.',
    checkboxText:
      'நான் ஒப்புக்கொள்கிறேன் மற்றும் பொறுப்புத் துறப்பை ஏற்கிறேன் — Profit Bull சந்தாதாரர் டாஷ்போர்டைப் பயன்படுத்துவதற்கு முன் இந்த அறிவிப்பைப் படித்து புரிந்துகொண்டு ஏற்றுக்கொள்கிறேன்.',
    futureLoginNote: 'இந்தப் பதிப்பிற்கு ஒருமுறை ஒப்புதல் அளித்த பிறகு, அடுத்த உள்நுழைவுகள் நேரடியாக டாஷ்போர்டைத் திறக்கும்.',
    agreeAndContinue: 'நான் ஒப்புக்கொள்கிறேன் — டாஷ்போர்டைத் திற',
    savingAcceptance: 'ஒப்புதல் சேமிக்கப்படுகிறது...',
    networkError: 'ஒப்புதலைச் சேமிக்கும்போது இணையப் பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்.',
    sections: [
      {
        number: 1,
        title: 'உறுதியான லாபம் இல்லை',
        content:
          'பங்குச் சந்தை வர்த்தகம் சந்தை அபாயங்களுக்கு உட்பட்டது. Profit Bull எந்தவொரு லாபத்திற்கோ, நிலையான வருமானத்திற்கோ அல்லது வெற்றிகரமான வர்த்தகத்திற்கோ உத்தரவாதம் அளிக்காது.',
      },
      {
        number: 2,
        title: 'கல்வி மற்றும் தகவல் நோக்கம்',
        content:
          'அனைத்து பங்கு பரிந்துரைகள், வர்த்தக சிக்னல்கள், சந்தை பகுப்பாய்வு, நுழைவு விலைகள், ஸ்டாப்-லாஸ் மற்றும் இலக்கு விலைகள் கல்வி மற்றும் தகவல் நோக்கங்களுக்காக மட்டுமே வழங்கப்படுகின்றன.',
      },
      {
        number: 3,
        title: 'முதலீட்டு அபாயம்',
        content:
          'பங்குகள், பியூச்சர்ஸ் & ஆப்ஷன்ஸ் (F&O), இன்ட்ராடே மற்றும் பிற சந்தை கருவிகளில் வர்த்தகம் செய்வது கணிசமான நிதி அபாயத்தைக் கொண்டுள்ளது. உங்கள் முதலீட்டின் ஒரு பகுதியையோ முழுவதையுமோ இழக்க நேரிடலாம்.',
      },
      {
        number: 4,
        title: 'நிதி ஆலோசனை அல்ல',
        content:
          'இந்தத் தளத்தின் மூலம் வழங்கப்படும் தகவல்கள் தனிப்பட்ட முதலீட்டு ஆலோசனையாகக் கருதப்படக் கூடாது. முதலீட்டு முடிவுகளை எடுப்பதற்கு முன் SEBI-பதிவு பெற்ற முதலீட்டு ஆலோசகரை அணுகவும்.',
      },
      {
        number: 5,
        title: 'சுயாதீன முடிவுகள்',
        content:
          'சந்தாதாரர்கள் தங்கள் சொந்த வர்த்தகம் மற்றும் முதலீட்டு முடிவுகளுக்குத் தாங்களே முழுப் பொறுப்பாவார்கள். எப்போதும் சொந்த ஆய்வு செய்து உங்கள் அபாயத் திறனை மதிப்பிடுங்கள்.',
      },
      {
        number: 6,
        title: 'சந்தை ஏற்ற இறக்கம்',
        content:
          'சந்தை நிலைமைகள், செய்திகள் மற்றும் பொருளாதார நிகழ்வுகளால் பங்கு விலைகள் வேகமாக மாறக்கூடும். உண்மையான வர்த்தக விலைகள் காட்டப்படும் சிக்னல்களிலிருந்து வேறுபடலாம்.',
      },
      {
        number: 7,
        title: 'பொறுப்பு வரம்பு',
        content:
          'சட்டத்தால் அனுமதிக்கப்படும் அளவிற்கு, தளத்தில் வழங்கப்பட்ட தகவல் அல்லது சிக்னல்களைப் பயன்படுத்துவதால் ஏற்படும் நேரடி அல்லது மறைமுக நிதி இழப்புகளுக்கு Profit Bull, அதன் உரிமையாளர்கள், நிர்வாகிகள் அல்லது பணியாளர்கள் பொறுப்பல்ல.',
      },
      {
        number: 8,
        title: 'சந்தா கட்டணம்',
        content:
          'சந்தா கட்டணம் தளத்தின் அம்சங்கள் மற்றும் சேவைகளைப் பயன்படுத்துவதற்கான கட்டணமாகும். சந்தா கட்டணம் செலுத்துவது லாபத்திற்கு உத்தரவாதம் அளிக்காது.',
      },
      {
        number: 9,
        title: 'வர்த்தக இழப்புகளுக்குப் பணம் திரும்பப் பெற முடியாது',
        content:
          'வர்த்தக நடவடிக்கைகளில் ஏற்படும் சந்தை இழப்புகளுக்கு சந்தாதாரர்கள் இழப்பீடு அல்லது கட்டணத் திரும்பப் பெறுதல் கோர முடியாது.',
      },
      {
        number: 10,
        title: 'பொறுப்புத் துறப்பு ஏற்பு',
        content:
          'Profit Bull தளத்தைப் பயன்படுத்துவதன் மூலம், சந்தாதாரர்கள் இந்தப் பொறுப்புத் துறப்பைப் படித்து, புரிந்துகொண்டு ஒப்புக்கொள்கிறார்கள்.',
      },
    ],
  },
  settingsModal: {
    title: 'ஸ்கேனர் & எச்சரிக்கை அமைப்புகள்',
    subtitle: 'காட்சி மொழி, எச்சரிக்கை முறை, ஒலி மற்றும் சந்தை மறுபதிவை அமைக்கவும்.',
    displayLanguageTitle: 'காட்சி மொழி (Language)',
    displayLanguageSubtitle: 'சந்தாதாரர் பக்கங்கள் மற்றும் அறிவிப்புகளுக்கான மொழியைத் தேர்ந்தெடுக்கவும்',
    audioNotificationsHeading: 'ஒலி & அறிவிப்புகள்',
    audioSynthesizerTitle: 'ஒலி எச்சரிக்கை',
    audioSynthesizerDesc: 'Buy Call மற்றும் Buy Put பிரேக்அவுட்டுகளுக்கு தனி ஒலி',
    hapticTitle: 'மொபைல் அதிர்வு எச்சரிக்கை',
    hapticDesc: 'விலை பிரேக்அவுட் நிலையைத் தாண்டும்போது அதிர்வு',
    pushTitle: 'உலாவி புஷ் அறிவிப்புகள்',
    pushDesc: 'பின்புலத்தில் இருக்கும்போது அறிவிப்பு',
    pushEnabled: 'இயக்கப்பட்டது',
    pushAllow: 'அனுமதி',
    breakoutModeHeading: 'பிரேக்அவுட் கண்டறிதல் முறை',
    ltpInstantTitle: '1. உடனடி LTP',
    ltpInstantDesc: 'நேரடி LTP பிரேக்அவுட் நிலையைத் தாண்டியவுடன் உடனடி சிக்னல்.',
    candleCloseTitle: '2. 1-நிமிட கேண்டில் முடிவு',
    candleCloseDesc: 'குறிப்பு நிலைக்கு வெளியே 1-நிமிட கேண்டில் முடிவை உறுதி செய்கிறது.',
    sessionFeedHeading: 'சந்தை ஊட்ட முறை',
    marketClockSource: 'சந்தை நேர மூலம்',
    liveIst: 'நேரடி IST',
    replay: 'மறுபதிவு',
    provider: 'வழங்குநர்',
    feedType: 'ஊட்ட வகை',
    latency: 'தாமதம்',
    approvedSubscriber: 'அங்கீகரிக்கப்பட்ட சந்தாதாரர்',
    administrator: 'நிர்வாகி',
  },
  marketOverview: {
    liveNseSession: 'நேரடி NSE அமர்வு',
    momentumFeed: 'தினசரி F&O வேக ஊட்டம்',
    replayLabel: 'சிமுலேஷன் மறுபதிவு',
    updated: 'புதுப்பிப்பு',
    niftyIndex: 'நிஃப்டி 50 குறியீடு',
    pts: 'புள்ளிகள்',
    marketDirection: 'சந்தை திசை',
    bullishWatchlist: 'வாங்குதல் & விற்றல் பட்டியல்கள் செயலில்',
    bearishWatchlist: 'இறக்கப் பட்டியல் மட்டுமே',
    clearancePending: 'மதிப்பீடு நடைபெறுகிறது',
    candle915: 'அமர்வு சிக்னல்',
    volumeSentiment: 'வால்யூம் போக்கு',
    dominantSide: 'ஆதிக்கத் தரப்பு',
    scannerStage: 'சிக்னல் நிலை',
    activeScan: 'நேரடி ஊட்டம்',
    preLockScan: 'தயாராகிறது',
    waiting920: 'காத்திருப்பு',
    allFiltersActive: 'நேரடி சிக்னல் கண்காணிப்பு செயலில்',
    locksAt925: 'சிக்னல்கள் விரைவில் திறக்கும்',
    volumeFlowHeading: 'ஏற்றம் vs இறக்கம் வால்யூம் ஓட்டம்',
    gainers: 'ஏற்றப் பங்குகள்',
    losers: 'இறக்கப் பங்குகள்',
    showBar: 'காட்டு',
    hideBar: 'மறை',
    candleFormingNotice:
      'சந்தை தொடக்க அமர்வு: சந்தை திசை நிலைபெற்றதும் பட்டியல்களும் பிரேக்அவுட் சிக்னல்களும் தானாகத் திறக்கும்.',
    redCandleNotice:
      'இறக்கச் சந்தை போக்கு: குறியீட்டு அழுத்தத்திற்கு ஏற்ப இறக்க வாய்ப்புகள் முன்னுரிமைப்படுத்தப்படுகின்றன.',
    dojiCandleNotice:
      'நடுநிலை சந்தை அமர்வு: தொடக்க விலைக்கு அருகில் உள்ளது. எல்லை உடையும்போது திசை புதுப்பிக்கப்படும்.',
  },
  signalsAndLists: {
    breakoutSignalsTitle: 'பிரேக்அவுட் சிக்னல்கள்',
    activeSuffix: 'செயலில்',
    breakoutSignalsDesc:
      'நேரடி விலை Call பிரேக்அவுட் நிலையைத் தாண்டினால் அல்லது Put பிரேக்டவுன் நிலைக்குக் கீழே சென்றால் சிக்னல் வரும்.',
    ltpInstant: 'உடனடி LTP',
    candleClose: '1-நிமிட கேண்டில்',
    testCall: 'சோதனை கால்',
    testPut: 'சோதனை புட்',
    clearLog: 'அழி',
    monitoringHeading: 'செயல் பிரேக்அவுட்டுகள் கண்காணிக்கப்படுகின்றன',
    monitoringDesc:
      'முக்கிய நிலைகள் உடைந்தவுடன் தகுதியான F&O பிரேக்அவுட் கார்டுகளும் ஒலி எச்சரிக்கையும் தானாகத் தோன்றும்.',
    topBullishTitle: 'சிறந்த 2 ஏற்றப் பங்குகள்',
    topBullishSub: 'முக்கிய வேகப் பட்டியல்',
    longWatchlist: 'வாங்கல் பட்டியல்',
    topBearishTitle: 'சிறந்த 2 இறக்கப் பங்குகள்',
    topBearishSub: 'முக்கிய வேகப் பட்டியல்',
    shortWatchlist: 'விற்றல் பட்டியல்',
    noBullishStocks: 'தற்போது செயல் ஏற்றப் பங்குகள் இல்லை. சந்தை வேகம் இணையும்போது வாய்ப்புகள் தானாகத் தோன்றும்.',
    noBearishStocks: 'தற்போது செயல் இறக்கப் பங்குகள் இல்லை. சந்தை வேகம் இணையும்போது வாய்ப்புகள் தானாகத் தோன்றும்.',
    refHigh: 'பிரேக்அவுட் நிலை',
    refLow: 'பிரேக்டவுன் நிலை',
    oiSpurt: 'OI மாற்றம்',
    volume: 'வால்யூம்',
    breakoutDistance: 'பிரேக்அவுட் தூரம்',
    shortlistTitle: 'செயல் பட்டியல்',
    stocksSuffix: 'பங்குகள்',
    shortlistDesc: 'ATM ஆப்ஷன் சிக்னல்கள், இன்ட்ராடே இலக்குகள் மற்றும் முக்கிய நிலைகள்.',
    niftyFilter: 'சந்தை போக்கு',
  },
  subscriptionPage: {
    activeStatus: 'செயலில்',
    expiredStatus: 'காலாவதி · புதுப்பித்தல் தேவை',
    pendingPlanStatus: 'அங்கீகரிக்கப்பட்டது · திட்டம் தேர்வு',
    renewHeading: 'உங்கள் சந்தாவைப் புதுப்பிக்கவும்',
    activePlanHeading: 'செயலில் உள்ள சந்தா',
    choosePlanHeading: 'உங்கள் சந்தா திட்டத்தைத் தேர்வு செய்க',
    startedLabel: 'தொடக்கம்',
    expiresLabel: 'முடிவு',
    openScanner: 'ஸ்கேனர் முனையத்தைத் திற',
    oneMonthLabel: '1 மாதம்',
    threeMonthsBestValue: '3 மாதங்கள் · சிறந்த மதிப்பு',
    currentPlan: 'தற்போதைய திட்டம்',
    startDate: 'தொடக்கத் தேதி',
    expiryDate: 'முடிவுத் தேதி',
    managedByAdmin: 'செயல் திட்டம் நிர்வாகியால் நிர்வகிக்கப்படுகிறது.',
    contactAdminUpgrade: 'திட்டத்தை மேம்படுத்த நிர்வாகியைத் தொடர்பு கொள்ளவும்.',
    myBrokerApiTitle: 'என் புரோக்கர் API விவரங்கள்',
    encryptedStorageNote: 'மறைகுறியாக்கப்பட்ட தனிப்பட்ட சந்தாதாரர் சேமிப்பு',
    verifiedReady: 'சரிபார்க்கப்பட்டது & தயார்',
    attentionNeeded: 'சரிபார்ப்பு தேவை',
    savedSecurely: 'பாதுகாப்பாக சேமிக்கப்பட்டது',
    notConfigured: 'அமைக்கப்படவில்லை',
    updateApiDetails: 'API விவரங்களைப் புதுப்பி',
  },
  performance: {
    title: 'என் வர்த்தக செயல்திறன்',
    exportCsv: 'CSV பதிவிறக்கம்',
    exporting: 'பதிவிறக்குகிறது...',
    allFilter: 'அனைத்தும்',
    searchPlaceholder: 'பங்கு குறியீடு அல்லது பெயர் தேடுக...',
    noTradesYet: 'உங்கள் கணக்கிற்கு இதுவரை வர்த்தகப் பதிவுகள் இல்லை.',
  },
  fo: {
    heading: 'தானியங்கி NSE F&O வர்த்தகம்',
    subheading: 'NIFTY · BANK NIFTY · F&O பங்குகள் CE/PE சிக்னல்கள்',
    squareOffAll: 'அனைத்தையும் க்ளோஸ் செய்',
    totalTrades: 'மொத்த வர்த்தகம்',
    openNow: 'திறந்தவை',
    targetHits: 'டார்கெட் ஹிட்',
    slHits: 'SL ஹிட்',
    recoveryAmount: 'மீட்புத் தொகை',
    remainingTrades: 'மீதமுள்ள வர்த்தகம்',
    liveNetPnl: 'நேரலை நிகர P&L',
    dailyLossCap: 'தினசரி இழப்பு வரம்பு',
    squareOffStatus: 'ஸ்கொயர்-ஆஃப்',
    openPositionsTitle: 'திறந்த இன்ட்ராடே நிலைகள்',
    signalsTitle: 'செல்லுபடியாகும் CE / PE சிக்னல்கள்',
  },
};

export const SUBSCRIBER_TRANSLATION_MAP: Record<SubscriberLanguageCode, SubscriberTranslations> = {
  en: EN_TRANSLATIONS,
  hi: HI_TRANSLATIONS,
  mr: MR_TRANSLATIONS,
  gu: GU_TRANSLATIONS,
  ta: TA_TRANSLATIONS,
};
