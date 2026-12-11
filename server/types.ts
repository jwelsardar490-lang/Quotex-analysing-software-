import type {
  ClientReviewRecord,
  ExperiencePreferences,
  MemberIdentityRecord,
} from '../shared/experienceTypes.ts';

export interface AccessKeyRecord {
  id: string;
  label: string;
  prefix: string;
  hash: string;
  salt: string;
  encryptedKey?: string | null;
  active: boolean;
  revoked?: boolean;
  revokedAt?: string | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  boundEmail?: string | null;
  assignedUserId?: string | null;
}

export interface UserAccessPasswordRecord {
  id: string;
  label: string;
  prefix: string;
  hash: string;
  salt: string;
  encryptedValue?: string | null;
  active: boolean;
  revoked: boolean;
  revokedAt?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  expiresAt: string | null;
  durationDays?: number | null;
  lastUsedAt: string | null;
  usageCount: number;
  createdBy?: string | null;
}

export type UserAccountStatus = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' | 'REVOKED';

export interface UserAccountRecord {
  id: string;
  email: string;
  name: string;
  picture?: string;
  profileCustomized?: boolean;
  status: UserAccountStatus;
  assignedKeyId: string | null;
  assignedKeyLabel?: string | null;
  accessExpiresAt: string | null;
  registeredAt: string;
  lastLoginAt: string | null;
  lastActiveAt: string | null;
}

export interface AdminAuditLogRecord {
  id: string;
  action: string;
  actorId?: string | null;
  actorEmail: string;
  targetType: 'ADMIN' | 'KEY' | 'PASSWORD' | 'USER' | 'SYSTEM' | 'REVIEW';
  targetId?: string | null;
  summary: string;
  status?: 'SUCCESS' | 'FAILED';
  createdAt: string;
  ip?: string | null;
}

export type SignalDirection = 'CALL' | 'PUT' | 'NO TRADE';
export type SignalOutcome = 'PENDING' | 'WIN' | 'LOSS' | 'DRAW' | 'UNVERIFIED' | 'NO DATA' | 'NEUTRAL';
export type SignalResultType =
  | 'DIRECT_WIN'
  | 'MTG_WIN'
  | 'LOSS'
  | 'DRAW'
  | 'PENDING'
  | 'UNVERIFIED'
  | 'NO_DATA';

export type MarketType = 'REAL' | 'OTC';
export type MarketVenue = 'REAL_MARKET' | 'QUOTEX_OTC' | 'DERIV_SYNTHETIC';
export type DataSourceProvider = 'QUANTEX' | 'BINANCE' | 'TWELVE_DATA' | 'DERIV' | 'OTCHARTS' | 'UNAVAILABLE';
export type MarketDataApiMode = 'quantex' | 'twelve_data' | 'mix';
export type DataSourceBadge =
  | 'QUANTEX LIVE'
  | 'BINANCE SPOT'
  | 'TWELVE DATA'
  | 'TWELVE DATA FALLBACK'
  | 'QUANTEX + TWELVE DATA MIX'
  | 'DERIV SYNTHETIC 24/7'
  | 'OTCHARTS QUOTEX OTC (REST)'
  | 'AI VISION OTC'
  | 'DATA UNAVAILABLE';
export type GeminiValidationStatus = 'VERIFIED' | 'UNAVAILABLE' | 'TIMEOUT' | 'SKIPPED';
export type AiProviderId = 'gemini' | 'chatgpt' | 'claude' | 'groq' | 'mix';
export type AiValidationStatus =
  | 'VERIFIED'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'SKIPPED'
  | 'AUTH_ERROR'
  | 'RATE_LIMITED'
  | 'MODEL_UNAVAILABLE'
  | 'INVALID_RESPONSE';

export interface MixSingleProviderAnalysis {
  provider: 'gemini' | 'chatgpt';
  providerLabel: string;
  direction: SignalDirection;
  confidence: number;
  market_regime?: string;
  trend: string;
  support?: number[] | string;
  resistance?: number[] | string;
  indicators?: Record<string, unknown> | string;
  confirmed_patterns?: string[];
  risk_factors?: string[];
  analysis_summary: string;
  modelUsed?: string | null;
  status: 'SUCCESS' | 'FAILED';
  error?: string;
}

export interface MixAnalysisDetails {
  agreementStatus: 'AGREEMENT' | 'DISAGREEMENT' | 'ONE_PROVIDER_FAILED' | 'BOTH_FAILED';
  agreementScore: number; // 0 - 100 based on confluence
  gemini: MixSingleProviderAnalysis;
  chatgpt: MixSingleProviderAnalysis;
  sharedEvidence: string[];
  conflictingEvidence: string[];
  combinedAssessment: string;
  signalQualityGatePassed: boolean;
  qualityGateDetails?: {
    minConfidenceMet: boolean;
    confluenceMet: boolean;
    noSevereWarnings: boolean;
    rejectionReason?: string;
  };
  finalDirection: SignalDirection;
  failedProvider?: 'gemini' | 'chatgpt' | 'both' | null;
}

export interface StandardizedAiResponse {
  provider: AiProviderId;
  pair: string;
  market_type: MarketType;
  direction: SignalDirection;
  entry_price: number | null;
  entry_time_utc: string;
  expiry_time_utc: string;
  timeframe: string;
  confidence: number | null;
  market_regime: string;
  trend: string;
  support: number[];
  resistance: number[];
  indicators: Record<string, number | string | boolean | null>;
  confirmed_patterns: string[];
  risk_factors: string[];
  analysis_summary: string;
  bangla_warning: string;
  data_quality: string;
}

export type MtfTargetTimeframe = '1min' | '5min' | '15min' | '30min' | '1h';

export type MarketRegime6 =
  | 'TRENDING MARKET'
  | 'SIDEWAYS MARKET'
  | 'HIGH VOLATILITY'
  | 'LOW VOLATILITY'
  | 'REVERSAL ZONE'
  | 'CHOPPY MARKET';

export interface MultiTimeframeSnapshot {
  timeframe: MtfTargetTimeframe;
  role?: 'ENTRY_TIMING' | 'SHORT_TERM_TREND' | 'MAIN_TREND' | 'MAJOR_ZONES';
  available: boolean;
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  momentumBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  emaAlignment: string;
  emaSlope?: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE';
  rsi14: number | null;
  macdHistogram?: number | null;
  adx14: number | null;
  support?: number | null;
  resistance?: number | null;
  patternConfirmation?: string;
  candlesCount: number;
  closedCandlesCount?: number;
  chronologicalValid?: boolean;
  freshnessOk?: boolean;
}

export interface SmartEntryTimingReport {
  quality: 'OPTIMAL' | 'ACCEPTABLE' | 'LATE_OR_EXTENDED' | 'REJECTED';
  score: number;
  candleClosed: boolean;
  entryZoneType: string;
  breakoutConfirmed: boolean;
  retestConfirmed: boolean;
  wickRejectionConfirmed: boolean;
  momentumVolumeConfirmed: boolean;
  overextended: boolean;
  higherTfAligned: boolean;
  timeframeSuitable: boolean;
  reasons: string[];
}

export interface EconomicNewsFilterReport {
  status: 'CLEAR' | 'SPIKE_DETECTED';
  atrSpikeRatio: number;
  note: string;
  calendarStatus?: 'AVAILABLE' | 'UNAVAILABLE';
  riskType?: 'NONE' | 'UNEXPECTED_VOLATILITY_SPIKE' | 'SCHEDULED_EVENT_RISK';
  affectedCurrencies?: string[];
  monitoredEventCategories?: string[];
  scheduledEvents?: Array<{
    title: string;
    currency: string;
    impact: 'HIGH' | 'MEDIUM';
    scheduledTimeUtc: string;
    minutesAway: number;
  }>;
  calendarNote?: string;
}

export interface AdvancedAnalysisReport {
  mtf: {
    snapshots: MultiTimeframeSnapshot[];
    alignedCount: number;
    availableCount: number;
    alignmentScore: number;
    dominantBias: 'BULLISH' | 'BEARISH' | 'MIXED' | 'UNAVAILABLE';
    htfBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
    alignmentTier?: 'STRONG' | 'PARTIAL' | 'CONFLICT' | 'UNAVAILABLE';
    conflictDetected?: boolean;
    conflictNote?: string;
    confidenceAdjustment?: number;
    summary: string;
  };
  smc: {
    supplyZones: Array<{low: number; high: number; strength: string}>;
    demandZones: Array<{low: number; high: number; strength: string}>;
    orderBlocks: Array<{type: 'BULLISH' | 'BEARISH'; low: number; high: number}>;
    fairValueGaps: Array<{type: 'BULLISH' | 'BEARISH'; low: number; high: number}>;
    liquiditySweeps: {detected: boolean; side: 'BUY_SIDE' | 'SELL_SIDE' | 'NONE'; note: string};
  };
  indicators: {
    adx14: number;
    plusDi: number;
    minusDi: number;
    stochRsiK: number;
    stochRsiD: number;
    rsiDivergence: 'BULLISH' | 'BEARISH' | 'NONE';
    bbSqueeze: boolean;
    vwap: number | null;
    vwapStatus: 'AVAILABLE' | 'UNAVAILABLE';
    vwapPosition: 'ABOVE' | 'BELOW' | 'UNAVAILABLE';
    confluenceScore: number;
  };
  intelligence: {
    marketRegime: string;
    marketRegimeCode?: MarketRegime6;
    regimeDetail?: string;
    reversalVsPullback?: {
      classification: 'ACTUAL_REVERSAL' | 'TEMPORARY_PULLBACK' | 'NEUTRAL';
      confidenceNote: string;
    };
    smartEntryTiming?: SmartEntryTimingReport;
    chartPatterns: string[];
    falseBreakoutDetected: boolean;
    falseBreakoutNote: string;
    momentumExhaustion: 'BULLISH_EXHAUSTION' | 'BEARISH_EXHAUSTION' | 'NONE';
    newsVolatilityFilter: EconomicNewsFilterReport;
    sessionAnalysis: {session: TradingSessionName; liquidityQuality: 'HIGH' | 'MODERATE' | 'LOW'; note: string};
    noiseFilter: {isNoisy: boolean; chopIndex: number; note: string};
    expirySuitability: {recommendedExpiry: string; aligned: boolean; note: string};
  };
  verification: {
    dataQualityScore: number;
    dataQualityLabel: 'HIGH' | 'MODERATE' | 'DEGRADED' | 'UNAVAILABLE';
    candlesCount: number;
    duplicateCandlesRemoved: number;
    missingCandleGaps: number;
    abnormalPriceGaps?: number;
    liveCandleValid: boolean;
    staleDataDetected: boolean;
    walkForwardWinRate: number | null;
    outOfSampleTrades: number;
    historicalDisclaimer: string;
    strategyStats: Array<{strategy: string; wins: number; losses: number; draws: number; winRate: number | null}>;
    falseSignalsCount: number;
    falseSignalsRate: number | null;
  };
  directionComparison: {
    callStrengthPct: number;
    putStrengthPct: number;
    netAdvantage: number;
    duplicateSignalPrevented: boolean;
  };
  executionStepsCompleted: number;
  moduleStatuses: Record<string, 'EXECUTED' | 'UNAVAILABLE'>;
}

export interface Candle {
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface MarketStructureAnalysis {
  sequence: string[];
  lastEvent: 'BOS BULLISH' | 'BOS BEARISH' | 'CHOCH BULLISH' | 'CHOCH BEARISH' | 'CONSOLIDATION';
  bias: 'BULLISH' | 'BEARISH' | 'RANGING';
  lastSwingHigh: number;
  lastSwingLow: number;
}

export interface VolumeAnalysis {
  available: boolean;
  sourceType: 'EXCHANGE_OR_FEED' | 'TICK_VOLUME' | 'UNAVAILABLE';
  currentVolume: number | null;
  averageVolume: number | null;
  volumeRatio: number | null;
  isSpike: boolean;
  confirmation: 'CONFIRMED' | 'WEAK' | 'UNAVAILABLE';
  buyingSellingPressure: 'BUY_DOMINANT' | 'SELL_DOMINANT' | 'BALANCED' | 'UNAVAILABLE';
  note: string;
}

export type DualApiStatus =
  | 'VERIFIED'
  | 'VERIFIED_SINGLE_KEY'
  | 'FAILOVER_KEY_1'
  | 'FAILOVER_KEY_2'
  | 'FAILOVER_KEY_3'
  | 'FAILOVER_KEY_4'
  | 'FAILOVER_KEY_5'
  | 'FAILOVER_CACHED'
  | 'CONFLICT'
  | 'FAILED';

export interface ProviderAttemptSummary {
  provider: Exclude<DataSourceProvider, 'UNAVAILABLE'>;
  keySlot?: string;
  outcome: 'SUCCESS' | 'FAILED';
  reasonCode: string;
  at: string;
}

export interface SignalSourceTelemetry {
  provider: DataSourceProvider;
  usedKeySlot?: string;
  failedAttempts: ProviderAttemptSummary[];
  requestTimestamp: string;
  dataTimestamp: string;
  freshnessOk: boolean;
  candleAgeMinutes: number | null;
  symbol: string;
  timeframe: string;
}

export interface DualApiVerification {
  apiStatus: DualApiStatus;
  keysConfigured: number;
  usedKeySlot?: 'KEY_1' | 'KEY_2' | 'KEY_3' | 'KEY_4' | 'KEY_5';
  key1Status: string;
  key2Status: string;
  key3Status?: string;
  key4Status?: string;
  key5Status?: string;
  freshnessOk: boolean;
  staleReason?: string;
  candleAgeMinutes: number | null;
  duplicateCandlesRemoved: number;
  missingCandleGaps: number;
  abnormalPriceGaps?: number;
  incompleteCandlesDetected?: boolean;
  crossCheckConflict: boolean;
  crossCheckNote: string;
  fetchedAt: string;
}

export type TradingSessionName = 'ASIAN' | 'LONDON' | 'NEW_YORK';
export type MarketConditionRegime =
  | 'TRENDING_NORMAL'
  | 'RANGING'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'REVERSAL_ZONE'
  | 'CHOPPY';
export type StrategyId =
  | 'TREND_RIBBON'
  | 'STRUCTURE_BREAKOUT'
  | 'MOMENTUM_CROSSOVER'
  | 'SR_REVERSION'
  | 'NO_SETUP';

export type SignalWarningCode =
  | 'WEAK_STRUCTURE'
  | 'LOW_VOLATILITY'
  | 'CONFLICTING_INDICATORS'
  | 'UNCONFIRMED_CANDLE'
  | 'POOR_HISTORICAL_PERFORMANCE'
  | 'LOW_SAMPLE_SIZE'
  | 'PROVIDER_DISCREPANCY'
  | 'HIGH_VOLATILITY_NEWS'
  | 'LOW_CONFIDENCE'
  | 'STALE_DATA'
  | 'DATA_UNAVAILABLE';

export interface SignalWarning {
  code: SignalWarningCode;
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
  title: string;
  message: string;
}

export interface CandleConfirmationState {
  status: 'POTENTIAL' | 'CONFIRMED' | 'UNCONFIRMED';
  headline: string;
  isCandleForming: boolean;
  candleOpenAt: string;
  candleCloseAt: string;
  confirmedAt: string | null;
  remainingSeconds: number;
  elapsedPct: number;
  entryTimingValid: boolean;
  entryTimingNote: string;
}

export interface AdaptiveDimensionStat {
  label: string;
  wins: number;
  total: number;
  winRate: number | null;
}

export interface AdaptiveConfidenceReport {
  learned: boolean;
  insufficientSample: boolean;
  minSampleRequired: number;
  sampleCount: number;
  outOfSampleTrades: number;
  settledHistoryTrades: number;
  selectedStrategy: StrategyId;
  selectedStrategyLabel: string;
  session: TradingSessionName;
  marketCondition: MarketConditionRegime;
  directionSide: 'CALL' | 'PUT' | 'NEUTRAL';
  historicalWinRate: number | null;
  calibratedConfidence: number;
  baselineConfidence: number;
  adjustmentDelta: number;
  componentScores: {
    indicatorAgreement: number;
    multiTimeframe: number;
    priceAction: number;
    marketStructure: number;
    volatilityCondition: number;
    historicalEdge: number;
  };
  dimensions: {
    pair: AdaptiveDimensionStat;
    session: AdaptiveDimensionStat;
    strategy: AdaptiveDimensionStat;
    timeframe: AdaptiveDimensionStat;
    condition: AdaptiveDimensionStat;
    direction: AdaptiveDimensionStat;
    candlestickPattern?: AdaptiveDimensionStat;
    chartPattern?: AdaptiveDimensionStat;
    regime?: AdaptiveDimensionStat;
    indicatorCombination?: AdaptiveDimensionStat;
    strategyByRegime?: AdaptiveDimensionStat;
  };
  underperformingStrategies?: string[];
  bestStrategyForRegime?: {
    strategyLabel: string;
    winRate: number | null;
    sampleSize: number;
  };
  explanation: string;
}

export interface ProviderCrossCheckInfo {
  checked: boolean;
  primaryProvider: Exclude<DataSourceProvider, 'UNAVAILABLE'>;
  secondaryProvider?: Exclude<DataSourceProvider, 'UNAVAILABLE'>;
  primaryPrice: number;
  secondaryPrice?: number;
  divergencePct?: number;
  disagreed: boolean;
  note: string;
}

export interface DualMarketSourcePoint {
  provider: 'QUANTEX' | 'TWELVE_DATA';
  providerLabel: 'QUANTEX API' | 'TWELVE DATA';
  livePrice: number;
  dataTimestamp: string;
  candleAgeMinutes: number | null;
  candlesCount: number;
  latestCandle: Candle;
  recentCandles: Candle[];
  recentBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface DualMarketSourceComparison {
  mode: 'mix';
  pair: string;
  timeframe: string;
  validatedPrimaryProvider: 'QUANTEX' | 'TWELVE_DATA';
  selectionReason: string;
  quantex: DualMarketSourcePoint;
  twelveData: DualMarketSourcePoint;
  alignedCandlesCount: number;
  overlappingComparisons: Array<{
    timestampUtc: string;
    quantexClose: number;
    twelveDataClose: number;
    diffPct: number;
    quantexDirection: 'BULLISH' | 'BEARISH' | 'DOJI';
    twelveDataDirection: 'BULLISH' | 'BEARISH' | 'DOJI';
  }>;
  latestPriceDiffAbs: number;
  latestPriceDiffPct: number;
  meanAlignedCloseDiffPct: number | null;
  timestampSkewSec: number | null;
  agreementStatus: 'ALIGNED' | 'MINOR_DISAGREEMENT' | 'MODERATE_DISAGREEMENT' | 'SEVERE_CONFLICT';
  disagreements: string[];
  summary: string;
}

export interface TechnicalMetrics {
  rsi14: number;
  macdLine: number;
  macdSignal: number;
  macdHistogram: number;
  ema9: number;
  ema20: number;
  ema21: number;
  ema50: number;
  ema200: number | null;
  sma200: number | null;
  bollingerUpper: number;
  bollingerMiddle: number;
  bollingerLower: number;
  bollingerWidthPct: number;
  stochasticK: number;
  stochasticD: number;
  atr14: number;
  atrPct: number;
  roc5: number;
  nearestSupport: number;
  nearestResistance: number;
  majorSupportZones: number[];
  majorResistanceZones: number[];
  patterns: string[];
  higherTimeframeTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  marketStructure: MarketStructureAnalysis;
  volumeAnalysis: VolumeAnalysis;
  trendStrength: 'STRONG' | 'MODERATE' | 'WEAK';
  volatilityLevel: 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';
  momentumState: 'BULLISH' | 'BEARISH' | 'FLAT';
  priceActionStatus: string;
  supportResistanceStatus: string;
  riskRewardRatio: string;
  marketSession: string;
  historicalCalibrationRate: number | null;
  adx14?: number;
  plusDi?: number;
  minusDi?: number;
  stochRsiK?: number;
  stochRsiD?: number;
  vwap?: number | null;
  vwapStatus?: 'AVAILABLE' | 'UNAVAILABLE';
  bbSqueeze?: boolean;
  rsiDivergence?: 'BULLISH' | 'BEARISH' | 'NONE';
  confluenceScore?: number;
}

export type SignalVerificationStatus = 'PENDING' | 'PROVIDER_VERIFIED' | 'UNVERIFIED' | 'NO_DATA';

export interface GeneratedSignalRecord {
  id: string;
  userId?: string;
  email?: string;
  symbol: string;
  marketLogoId?: string;
  timeframe: string;
  direction: SignalDirection;
  entryPrice: number;
  entryTime: string;
  entryTimeBDT?: string;
  expiresAtBDT?: string;
  confidence: number;
  trendDirection: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  reasons: string[];
  aiSummary?: string | null;
  indicatorsSummary?: string;
  warningBn: string;
  warnings?: SignalWarning[];
  poorMarketCondition: boolean;
  dataSource: DataSourceProvider;
  dataSourceLabel: DataSourceBadge;
  marketDataApi?: MarketDataApiMode;
  providerCrossCheck?: ProviderCrossCheckInfo;
  mixMarketComparison?: DualMarketSourceComparison;
  analysisSource?: string;
  strategyUsed?: StrategyId;
  strategyLabel?: string;
  adaptiveConfidence?: AdaptiveConfidenceReport;
  candleConfirmation?: CandleConfirmationState;
  confirmationTimestamp?: string | null;
  geminiStatus: GeminiValidationStatus;
  geminiMessage: string;
  aiProvider?: AiProviderId;
  aiProviderLabel?: string;
  aiStatus?: AiValidationStatus;
  aiMessage?: string;
  aiModelUsed?: string | null;
  mixAnalysis?: MixAnalysisDetails;
  standardizedAiResponse?: StandardizedAiResponse | null;
  advancedAnalysis?: AdvancedAnalysisReport;
  quantexSignalUsed?: boolean;
  quantexSignalId?: string;
  payout?: number;
  dataTimestamp: string;
  createdAt: string;
  expiresAt: string;
  expiryDurationMs?: number;
  expiryLabel: string;
  signalStatus: 'VERIFIED LIVE DATA' | 'NO SETUP CONFIRMED' | 'DATA UNAVAILABLE';
  apiStatus?: DualApiStatus;
  apiVerification?: DualApiVerification;
  sourceTelemetry?: SignalSourceTelemetry;
  outcome: SignalOutcome;
  resultType?: SignalResultType;
  verificationStatus?: SignalVerificationStatus;
  verificationLabel?: string;
  lastVerificationError?: string;
  exitPrice?: number;
  exitTimestamp?: string;
  verifiedPrice?: number;
  mtgPrice?: number;
  verifiedAt?: string;
  outcomeCheckedAt?: string;
  verificationAttempts?: number;
  verificationProvider?: DataSourceProvider;
  verificationProviderLabel?: DataSourceBadge;
  providerMismatch?: boolean;
  providerMismatchNote?: string;
  settlementMethod?:
    | 'QUANTEX_CHECKER'
    | 'QUANTEX_CANDLES'
    | 'BINANCE_KLINES'
    | 'TWELVE_DATA_CANDLES'
    | 'DERIV_CANDLES'
    | 'OTCHARTS_REST_CANDLES'
    | 'VERIFIED_CANDLES'
    | 'LIVE_PRICE'
    | 'MANUAL_VERIFIED'
    | 'UNAVAILABLE';
  marketType?: MarketType;
  venue?: MarketVenue;
  otcSymbol?: string;
  isRestSnapshot?: boolean;
  lastUpdatedAt?: string;
  keyId: string;
  metrics: TechnicalMetrics;
  recentCandles: Candle[];
}

export interface StoreData {
  adminEmail?: string | null;
  adminSecretHash: string | null;
  adminSecretSalt: string | null;
  adminLastLoginAt?: string | null;
  adminPasswordUpdatedAt?: string | null;
  revokedAdminTokensBeforeMs?: number | null;
  revokedAdminJtis?: string[];
  allowDefaultDemoKeys?: boolean;
  keys: AccessKeyRecord[];
  accessPasswords?: UserAccessPasswordRecord[];
  users?: UserAccountRecord[];
  auditLogs?: AdminAuditLogRecord[];
  signals: GeneratedSignalRecord[];
  memberIdentities?: MemberIdentityRecord[];
  experiencePreferences?: Record<string, ExperiencePreferences>;
  clientReviews?: ClientReviewRecord[];
}

export interface MarketSymbol {
  symbol: string;
  name: string;
  category: 'Forex' | 'Crypto' | 'Commodities' | 'Indices & Equities' | 'Synthetic (24/7)';
  logoId?: string;
  currencyBase?: string;
  currencyQuote?: string;
  source?: 'QUANTEX_LIVE' | 'BINANCE_SPOT' | 'TWELVE_DATA' | 'DERIV' | 'OTCHARTS';
  marketType?: MarketType;
  venue?: MarketVenue;
  isOtc?: boolean;
  payout?: number | null;
  openNow?: boolean | null;
}

export type ScreenshotApiVerificationStatus =
  | 'VERIFIED'
  | 'VERIFIED_SINGLE_KEY'
  | 'FAILOVER_KEY_1'
  | 'FAILOVER_KEY_2'
  | 'FAILOVER_KEY_3'
  | 'FAILOVER_KEY_4'
  | 'FAILOVER_KEY_5'
  | 'FAILOVER_CACHED'
  | 'CONFLICT'
  | 'LIVE_MISMATCH'
  | 'OTC_VISION_VERIFIED'
  | 'OTC_UNSUPPORTED'
  | 'NEEDS_CONFIRMATION'
  | 'UNAVAILABLE'
  | 'FAILED';

export interface ScreenshotAnalysisResult {
  signal: SignalDirection;
  confidence: number;
  market: string;
  marketName?: string;
  timeframe: string;
  expiry: string;
  entry_price: string | null;
  entry_time?: string;
  entry_time_bdt?: string;
  expires_at?: string;
  expires_at_bdt?: string;
  data_timestamp?: string;
  created_at?: string;
  payout?: number;
  live_price: number | null;
  screenshot_price: string | null;
  trend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'UNCLEAR';
  price_action: string;
  volume_analysis: string;
  support: string;
  resistance: string;
  indicators: string;
  volume_notes: string;
  api_status: ScreenshotApiVerificationStatus;
  data_source?: DataSourceBadge;
  marketDataApi?: MarketDataApiMode;
  mixMarketComparison?: DualMarketSourceComparison;
  sourceTelemetry?: SignalSourceTelemetry;
  verification_note: string;
  screenshot_comparison?: string;
  gemini_vision_status?: GeminiValidationStatus;
  strategy_used?: string;
  candle_confirmation?: CandleConfirmationState;
  adaptive_confidence?: AdaptiveConfidenceReport;
  warnings?: SignalWarning[];
  recent_candles?: Candle[];
  candlestick_patterns?: {
    screenshot_patterns: string[];
    live_patterns: string[];
    matched_patterns: string[];
    recent_candles_visual: string[];
    chart_patterns?: string[];
    pattern_parity: 'ALIGNED' | 'PARTIAL' | 'CONFLICT' | 'VISION_ONLY';
    pattern_summary: string;
  };
  needsConfirmation?: boolean;
  isOtc?: boolean;
  reason: string;
  warning_bn: string;
  aiProvider?: AiProviderId;
  aiProviderLabel?: string;
  aiStatus?: AiValidationStatus;
  aiMessage?: string;
  aiModelUsed?: string | null;
  mixAnalysis?: MixAnalysisDetails;
  historySignalId?: string;
}

export interface ChartAIAnalysis {
  bias: SignalDirection;
  summary: string;
  keyLevels: string;
  riskNote: string;
  confidence?: number | null;
  warningBn?: string;
  geminiStatus?: GeminiValidationStatus;
  aiProvider?: AiProviderId;
  aiProviderLabel?: string;
  aiStatus?: AiValidationStatus;
  aiMessage?: string;
  aiModelUsed?: string | null;
  mixAnalysis?: MixAnalysisDetails;
  marketDataApi?: MarketDataApiMode;
  mixMarketComparison?: DualMarketSourceComparison;
}
