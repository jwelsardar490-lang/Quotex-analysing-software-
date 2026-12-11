import type {
  AdaptiveConfidenceReport,
  CandleConfirmationState,
  DataSourceProvider,
  DualApiVerification,
  ProviderCrossCheckInfo,
  SignalDirection,
  SignalWarning,
  TechnicalMetrics,
} from './types.ts';

export function buildComprehensiveWarnings(params: {
  direction: SignalDirection;
  confidence: number;
  dataSource: DataSourceProvider;
  metrics: TechnicalMetrics;
  bullPoints: number;
  bearPoints: number;
  candleConfirmation?: CandleConfirmationState;
  adaptiveConfidence?: AdaptiveConfidenceReport;
  providerCrossCheck?: ProviderCrossCheckInfo;
  apiVerification?: DualApiVerification;
  isPotentiallyStale?: boolean;
  extraWarnings?: SignalWarning[];
}): {
  warnings: SignalWarning[];
  poorMarketCondition: boolean;
  warningBn: string;
} {
  const {
    direction,
    confidence,
    dataSource,
    metrics,
    bullPoints,
    bearPoints,
    candleConfirmation,
    adaptiveConfidence,
    providerCrossCheck,
    apiVerification,
    isPotentiallyStale = false,
    extraWarnings = [],
  } = params;

  const warnings: SignalWarning[] = [];
  const seen = new Set<string>();

  const pushWarning = (w: SignalWarning) => {
    if (seen.has(w.code)) return;
    seen.add(w.code);
    warnings.push(w);
  };

  if (dataSource === 'UNAVAILABLE') {
    pushWarning({
      code: 'DATA_UNAVAILABLE',
      severity: 'HIGH',
      title: 'Live Data Unavailable',
      message: 'Real-time market data could not be verified from QUANTEX, Binance Spot, or Twelve Data. No trade signal issued.',
    });
  }

  if (isPotentiallyStale || apiVerification?.freshnessOk === false) {
    pushWarning({
      code: 'STALE_DATA',
      severity: 'HIGH',
      title: 'Stale or Delayed Market Data',
      message:
        apiVerification?.staleReason ||
        'Latest candle timestamp exceeds real-time freshness window or the market session may be closed.',
    });
  }

  if (providerCrossCheck?.disagreed || apiVerification?.crossCheckConflict) {
    pushWarning({
      code: 'PROVIDER_DISCREPANCY',
      severity: 'HIGH',
      title: 'Provider Price / Timestamp Discrepancy',
      message:
        providerCrossCheck?.disagreed
          ? providerCrossCheck.note
          : apiVerification?.crossCheckNote || 'Cross-check divergence detected between feeds.',
    });
  }

  if (candleConfirmation?.status === 'POTENTIAL' && direction !== 'NO TRADE') {
    pushWarning({
      code: 'UNCONFIRMED_CANDLE',
      severity: 'MEDIUM',
      title: 'Unconfirmed Forming Candle',
      message: `Current candle closes in ${candleConfirmation.remainingSeconds}s. Wait for candle close confirmation before entering.`,
    });
  }

  if (metrics.volatilityLevel === 'LOW') {
    pushWarning({
      code: 'LOW_VOLATILITY',
      severity: 'HIGH',
      title: 'Low Volatility Compression',
      message: `ATR volatility (${metrics.atrPct}%) is compressed. Breakout follow-through may fail or stall in choppy movement.`,
    });
  }

  if (metrics.volatilityLevel === 'EXTREME') {
    pushWarning({
      code: 'HIGH_VOLATILITY_NEWS',
      severity: 'HIGH',
      title: 'Extreme Volatility / Session Spike Alert',
      message: `Elevated ATR (${metrics.atrPct}%) & wide Bollinger Bands (${metrics.bollingerWidthPct}%) indicate possible news or session-open turbulence.`,
    });
  }

  if (metrics.trendStrength === 'WEAK' || metrics.marketStructure.bias === 'RANGING') {
    pushWarning({
      code: 'WEAK_STRUCTURE',
      severity: 'MEDIUM',
      title: 'Weak / Ranging Market Structure',
      message: `Market structure is ${metrics.marketStructure.lastEvent} (${metrics.trendStrength} trend). Directional continuation risk is elevated.`,
    });
  }

  const netEdge = Math.abs(bullPoints - bearPoints);
  const mtfConflict =
    (direction === 'CALL' && metrics.higherTimeframeTrend === 'BEARISH') ||
    (direction === 'PUT' && metrics.higherTimeframeTrend === 'BULLISH');
  if ((dataSource !== 'UNAVAILABLE' && netEdge < 10) || mtfConflict) {
    pushWarning({
      code: 'CONFLICTING_INDICATORS',
      severity: 'MEDIUM',
      title: 'Conflicting Indicators / Timeframes',
      message: mtfConflict
        ? `Current setup (${direction}) opposes higher-timeframe ${metrics.higherTimeframeTrend} bias.`
        : `Bullish (${bullPoints}) and bearish (${bearPoints}) indicator weights are closely balanced.`,
    });
  }

  if (adaptiveConfidence) {
    if (adaptiveConfidence.insufficientSample) {
      pushWarning({
        code: 'LOW_SAMPLE_SIZE',
        severity: 'INFO',
        title: 'Limited Historical Sample Size',
        message: `Only ${adaptiveConfidence.sampleCount}/${adaptiveConfidence.minSampleRequired} verified out-of-sample trades found. Using neutral historical baseline.`,
      });
    } else if (
      adaptiveConfidence.historicalWinRate !== null &&
      adaptiveConfidence.historicalWinRate < 48
    ) {
      pushWarning({
        code: 'POOR_HISTORICAL_PERFORMANCE',
        severity: 'HIGH',
        title: 'Below-Baseline Historical Performance',
        message: `Backtested win rate for ${adaptiveConfidence.selectedStrategyLabel} (${adaptiveConfidence.historicalWinRate}%) is below 48% in current conditions.`,
      });
    }
  }

  if (dataSource !== 'UNAVAILABLE' && direction !== 'NO TRADE' && confidence < 58) {
    pushWarning({
      code: 'LOW_CONFIDENCE',
      severity: 'MEDIUM',
      title: 'Low Calibrated Confidence',
      message: `Calibrated score (${confidence}%) reflects mixed technical or historical alignment. Reduce size or wait.`,
    });
  }

  for (const w of extraWarnings) {
    pushWarning(w);
  }

  const hasHigh = warnings.some((w) => w.severity === 'HIGH');
  const poorMarketCondition =
    hasHigh ||
    warnings.some(
      (w) =>
        w.code === 'WEAK_STRUCTURE' ||
        w.code === 'CONFLICTING_INDICATORS' ||
        w.code === 'LOW_CONFIDENCE',
    );

  let warningBn = 'মার্কেটের গঠন তুলনামূলক স্থিতিশীল রয়েছে। তবুও ঝুঁকি ব্যবস্থাপনা মেনে ট্রেড করুন।';
  if (seen.has('DATA_UNAVAILABLE')) {
    warningBn =
      'সতর্কতা: বর্তমানে QUANTEX, Binance Spot ও Twelve Data কোনো সার্ভার থেকেই লাইভ মার্কেট ডেটা পাওয়া যায়নি। তাই কোনো অনুমানভিত্তিক সিগন্যাল দেওয়া হয়নি।';
  } else if (seen.has('PROVIDER_DISCREPANCY')) {
    warningBn =
      'সতর্কতা: মার্কেট ডেটা প্রোভাইডারগুলোর দামের মধ্যে উল্লেখযোগ্য পার্থক্য পাওয়া গেছে। অতিরিক্ত সতর্কতা অবলম্বন করুন।';
  } else if (seen.has('STALE_DATA')) {
    warningBn =
      'সতর্কতা: মার্কেট ডেটা বিলম্বিত বা মার্কেট সেশন বন্ধ রয়েছে। সিগন্যালের নির্ভরযোগ্যতা কম হতে পারে।';
  } else if (seen.has('LOW_VOLATILITY')) {
    warningBn =
      'সতর্কতা: মার্কেটে ভোলাটিলিটি অনেক কম রয়েছে। এই অবস্থায় ব্রেকআউট ব্যর্থ হওয়ার ঝুঁকি বেশি।';
  } else if (seen.has('HIGH_VOLATILITY_NEWS')) {
    warningBn =
      'সতর্কতা: মার্কেটে অস্বাভাবিক উচ্চ ভোলাটিলিটি ও সম্ভাব্য নিউজ স্পাইক দেখা যাচ্ছে। অত্যন্ত সতর্ক থাকুন।';
  } else if (seen.has('POOR_HISTORICAL_PERFORMANCE')) {
    warningBn =
      'সতর্কতা: এই পেয়ার ও সেশনে বর্তমান স্ট্র্যাটেজির ঐতিহাসিক সাফল্যের হার কম। ছোট লট বা অপেক্ষা করাই নিরাপদ।';
  } else if (seen.has('UNCONFIRMED_CANDLE')) {
    warningBn =
      'সতর্কতা: বর্তমান ক্যান্ডেলটি এখনো চলমান রয়েছে। এন্ট্রির আগে ক্যান্ডেল ক্লোজ কনফার্মেশন পর্যন্ত অপেক্ষা করুন।';
  } else if (seen.has('WEAK_STRUCTURE') || seen.has('CONFLICTING_INDICATORS')) {
    warningBn =
      'সতর্কতা: মার্কেট স্ট্রাকচার দুর্বল বা ইন্ডিকেটরগুলোর মধ্যে মতভেদ রয়েছে। সাবধানে ট্রেড করুন।';
  } else if (seen.has('LOW_CONFIDENCE')) {
    warningBn =
      'সতর্কতা: বর্তমান মার্কেটে সিগন্যালের নির্ভরযোগ্যতা বা কনফিডেন্স তুলনামূলক কম। ছোট লটে ঝুঁকি নিয়ন্ত্রণ করে ট্রেড করুন।';
  } else if (seen.has('LOW_SAMPLE_SIZE')) {
    warningBn =
      'সতর্কতা: পর্যাপ্ত ঐতিহাসিক ব্যাকটেস্ট স্যাম্পল না থাকায় নিউট্রাল বেসলাইন ব্যবহার করা হয়েছে। ঝুঁকি ব্যবস্থাপনা মেনে ট্রেড করুন।';
  }

  return {warnings, poorMarketCondition, warningBn};
}
