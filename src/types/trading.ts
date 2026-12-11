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
export type Timeframe = '1min' | '5min' | '15min' | '30min' | '1h' | '4h' | '1day';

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

export interface MultiTimeframeSnapshot {
  timeframe: '1min' | '5min' | '15min' | '1h';
  available: boolean;
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  emaAlignment: string;
  rsi14: number | null;
  adx14: number | null;
  candlesCount: number;
}

export interface AdvancedAnalysisReport {
  mtf: {
    snapshots: MultiTimeframeSnapshot[];
    alignedCount: number;
    availableCount: number;
    alignmentScore: number;
    dominantBias: 'BULLISH' | 'BEARISH' | 'MIXED' | 'UNAVAILABLE';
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
    chartPatterns: string[];
    falseBreakoutDetected: boolean;
    falseBreakoutNote: string;
    momentumExhaustion: 'BULLISH_EXHAUSTION' | 'BEARISH_EXHAUSTION' | 'NONE';
    newsVolatilityFilter: {status: 'CLEAR' | 'SPIKE_DETECTED'; atrSpikeRatio: number; note: string};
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

export interface UserSession {
  role: 'member' | 'admin';
  keyId: string;
  label: string;
  email?: string;
  isAdmin?: boolean;
  prefix?: string;
  expiresAt: string | null;
}

export interface Candle {
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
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

export interface MarketQuote {
  symbol: string;
  name: string;
  price: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  change: number;
  percentChange: number;
  isMarketOpen: boolean | null;
  datetime: string;
  exchange?: string;
  sourceBadge?: DataSourceBadge;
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
  crossCheckConflict: boolean;
  crossCheckNote: string;
  fetchedAt: string;
}

export type TradingSessionName = 'ASIAN' | 'LONDON' | 'NEW_YORK';
export type MarketConditionRegime =
  | 'TRENDING_NORMAL'
  | 'RANGING'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY';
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

export interface GeneratedSignal {
  id: string;
  symbol: string;
  marketLogoId?: string;
  timeframe: Timeframe;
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

export interface SignalHistoryStats {
  totalSignals: number;
  directWins: number;
  mtgWins: number;
  totalWins: number;
  losses: number;
  drawsCount: number;
  pendingCount: number;
  unverifiedCount: number;
  noDataCount: number;
  settledCount: number;
  winRate: number | null;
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

export interface KeyHealthSummary {
  configured: boolean;
  status: string;
  requestsLastMinute: number;
  totalRequests: number;
  lastError: string | null;
}

export interface MarketConnectionStatus {
  configured: boolean;
  connected: boolean;
  provider: string;
  primarySource?: DataSourceBadge;
  status: 'CONNECTED' | 'KEY_MISSING' | 'RATE_LIMITED' | 'ERROR';
  message: string;
  detectedSecretNames?: {
    quantex: string[];
    twelveData: string[];
    gemini: string[];
    openai?: string[];
    claude?: string[];
    groq?: string[];
    otherCredentialEnvNames?: string[];
  };
  openaiConfigured?: boolean;
  openaiModelConfigured?: string;
  openai?: {
    configured: boolean;
    connected: boolean;
    status: 'CONNECTED' | 'KEY_MISSING' | 'AUTH_ERROR' | 'RATE_LIMITED' | 'UNAVAILABLE';
    message: string;
    envVarName: string | null;
    checkedAt: string;
    keysConfigured?: number;
    activeKeySlot?: 'KEY_1' | 'KEY_2' | 'KEY_3' | 'KEY_4' | 'KEY_5' | null;
    key1?: {
      slot: 'KEY_1' | 'KEY_2' | 'KEY_3' | 'KEY_4' | 'KEY_5';
      configured: boolean;
      envVarName: string | null;
      status: string;
      cooldownRemainingSec: number;
    };
    key2?: {
      slot: 'KEY_1' | 'KEY_2' | 'KEY_3' | 'KEY_4' | 'KEY_5';
      configured: boolean;
      envVarName: string | null;
      status: string;
      cooldownRemainingSec: number;
    };
  };
  claudeConfigured?: boolean;
  claudeModelConfigured?: string;
  claude?: {
    configured: boolean;
    connected: boolean;
    status: 'CONNECTED' | 'KEY_MISSING' | 'AUTH_ERROR' | 'RATE_LIMITED' | 'UNAVAILABLE';
    message: string;
    envVarName: string | null;
    checkedAt: string;
    modelConfigured?: string;
  };
  groqConfigured?: boolean;
  groqModelConfigured?: string;
  groqVisionModelConfigured?: string;
  groq?: {
    configured: boolean;
    connected: boolean;
    status: 'CONNECTED' | 'KEY_MISSING' | 'AUTH_ERROR' | 'RATE_LIMITED' | 'UNAVAILABLE';
    message: string;
    envVarName: string | null;
    checkedAt: string;
    modelConfigured?: string;
    visionModelConfigured?: string;
  };
  quantex?: {
    configured: boolean;
    connected: boolean;
    keysConfigured?: number;
    status: string;
    lastError?: string | null;
    livePairsCount?: number;
    key1?: KeyHealthSummary;
    key2?: KeyHealthSummary;
    serverStatus?: {
      reachable: boolean;
      status: string;
      marketDataStatus: string;
      apiOperational: boolean;
      serverTime?: string;
      checkedAt: string;
      error?: string;
    };
  };
  binance?: {
    configured: boolean;
    connected: boolean;
    status: string;
    supportedPairsCount?: number;
  };
  otcharts?: {
    configured: boolean;
    connected: boolean;
    venue: 'quotex';
    status: string;
    message?: string;
    symbolsCount?: number;
    planName?: string | null;
  };
  deriv?: {
    configured: boolean;
    connected: boolean;
    endpoint: string;
    activeSymbolsCount: number;
    latencyMs: number | null;
    checkedAt: string;
    error?: string;
  };
  keys?: {
    key1: KeyHealthSummary;
    key2: KeyHealthSummary;
    key3?: KeyHealthSummary;
    key4?: KeyHealthSummary;
    key5?: KeyHealthSummary;
  };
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

export type AccuracySampleStatus = 'SUFFICIENT' | 'INSUFFICIENT_SAMPLE';

export interface ConfidenceBandCalibration {
  band: '50-59%' | '60-69%' | '70-79%' | '80-89%' | '90-100%';
  minConfidence: number;
  maxConfidence: number;
  totalSignals: number;
  wins: number;
  losses: number;
  draws: number;
  pending: number;
  unverified: number;
  verifiedSampleSize: number;
  actualWinRate: number | null;
  expectedWinRate: number;
  calibrationGap: number | null;
  status: 'WELL_CALIBRATED' | 'OVERCONFIDENT' | 'UNDERCONFIDENT' | 'INSUFFICIENT_SAMPLE';
}

export interface PairAccuracyMetric {
  symbol: string;
  totalSignals: number;
  directWins: number;
  mtgWins: number;
  wins: number;
  losses: number;
  draws: number;
  pending: number;
  unverified: number;
  verifiedSampleSize: number;
  winRate: number | null;
  averageConfidence: number | null;
  falseSignalFrequency: number | null;
  dataQuality: 'HIGH' | 'MODERATE' | 'DEGRADED' | 'UNAVAILABLE';
  sampleStatus: AccuracySampleStatus;
  primaryTimeframe: string;
  primarySession: string;
}

export interface TimeframeAccuracyMetric {
  timeframe: string;
  label: string;
  totalSignals: number;
  wins: number;
  losses: number;
  draws: number;
  pending: number;
  unverified: number;
  verifiedSampleSize: number;
  winRate: number | null;
  performanceTier: 'OPTIMAL' | 'ACCEPTABLE' | 'UNDERPERFORMING' | 'INSUFFICIENT_SAMPLE';
}

export interface StrategyAccuracyMetric {
  strategyId: string;
  strategyLabel: string;
  totalSignals: number;
  wins: number;
  losses: number;
  draws: number;
  pending: number;
  unverified: number;
  verifiedSampleSize: number;
  winRate: number | null;
  maxConsecutiveLosses: number;
  estimatedDrawdownPct: number;
  recommendedRegime: string;
  status: 'RECOMMENDED' | 'MONITORING' | 'UNDERPERFORMING' | 'INSUFFICIENT_SAMPLE';
}

export interface AiProviderAccuracyMetric {
  provider: 'gemini' | 'chatgpt' | 'claude' | 'groq' | 'mix';
  providerLabel: string;
  totalSignals: number;
  wins: number;
  losses: number;
  draws: number;
  pending: number;
  unverified: number;
  verifiedSampleSize: number;
  winRate: number | null;
  averageConfidence: number | null;
  falseSignalCount: number;
  calibrationError: number | null;
}

export interface SessionAccuracyMetric {
  session: TradingSessionName | 'OVERLAP_LONDON_NY';
  sessionLabel: string;
  utcWindow: string;
  bdtWindow: string;
  totalSignals: number;
  wins: number;
  losses: number;
  draws: number;
  verifiedSampleSize: number;
  winRate: number | null;
  liquidityQuality: 'HIGH' | 'MODERATE' | 'LOW';
}

export type FailureDiagnosticCode =
  | 'FALSE_BREAKOUT'
  | 'MOMENTUM_EXHAUSTION'
  | 'INDICATOR_DIVERGENCE'
  | 'VOLATILITY_SPIKE'
  | 'STALE_CANDLE_MISMATCH'
  | 'ENTRY_TIMING_DELAY'
  | 'COUNTER_TREND_REGIME'
  | 'UNKNOWN_REVERSAL';

export interface LossDiagnosticRecord {
  signalId: string;
  symbol: string;
  timeframe: string;
  direction: SignalDirection;
  entryPrice: number;
  exitPrice?: number;
  entryTime: string;
  entryTimeBDT: string;
  primaryCode: FailureDiagnosticCode;
  title: string;
  evidence: string;
  mitigationSuggestion: string;
}

export interface StrategyParameterConfig {
  version: string;
  createdAt: string;
  title: string;
  parameters: {
    minAdxThreshold: number;
    rsiOverbought: number;
    rsiOversold: number;
    minConfidenceThreshold: number;
    requireMultiTimeframeConfirmation: boolean;
    candleConfirmationSeconds: number;
  };
  notes: string;
  appliedBy: string;
}

export interface StrategyImprovementProposal {
  id: string;
  category: 'FILTER' | 'TIMING' | 'PAIRS' | 'SESSION';
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
  title: string;
  observation: string;
  recommendedAction: string;
  expectedImpact: string;
  canAutoApply: boolean;
}

export interface HistoricalBacktestResult {
  isHistoricalSimulation: true;
  disclaimer: string;
  symbol: string;
  timeframe: string;
  lookbackCandles: number;
  testedAt: string;
  totalSimulatedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number | null;
  profitFactor: number | null;
  maxConsecutiveLosses: number;
  maxDrawdownPct: number;
  avgFavorableExcursionPct: number;
  avgAdverseExcursionPct: number;
  walkForwardConsistencyScore: number;
  tradesSummary: Array<{
    barIndex: number;
    time: string;
    direction: 'CALL' | 'PUT';
    entryPrice: number;
    exitPrice: number;
    outcome: 'WIN' | 'LOSS' | 'DRAW';
    strategy: string;
  }>;
}

export interface CompleteAccuracyReport {
  generatedAt: string;
  generatedAtBDT: string;
  totalSignalsTracked: number;
  verifiedOutcomes: {
    directWins: number;
    mtgWins: number;
    totalWins: number;
    losses: number;
    draws: number;
    pending: number;
    unverified: number;
    noData: number;
    verifiedSampleSize: number;
    verifiedWinRate: number | null;
    sampleSufficiencyStatus: AccuracySampleStatus;
    minRequiredSample: number;
  };
  confidenceCalibration: {
    bands: ConfidenceBandCalibration[];
    expectedCalibrationError: number | null;
    overallCalibrationVerdict: string;
  };
  pairPerformance: PairAccuracyMetric[];
  timeframePerformance: TimeframeAccuracyMetric[];
  strategyPerformance: StrategyAccuracyMetric[];
  aiComparison: {
    gemini: AiProviderAccuracyMetric;
    chatgpt: AiProviderAccuracyMetric;
    claude?: AiProviderAccuracyMetric;
    groq?: AiProviderAccuracyMetric;
    mix: AiProviderAccuracyMetric;
    directionDisagreementRate: number | null;
    consensusAgreementWinRate: number | null;
    consensusSampleCount: number;
  };
  sessionPerformance: SessionAccuracyMetric[];
  errorDiagnostics: {
    totalLossesAnalyzed: number;
    categoryCounts: Record<FailureDiagnosticCode, number>;
    recentDiagnostics: LossDiagnosticRecord[];
  };
  controlledImprovements: {
    activeConfig: StrategyParameterConfig;
    versionHistory: StrategyParameterConfig[];
    proposals: StrategyImprovementProposal[];
  };
  liveDemoStats: {
    providerVerifiedCount: number;
    brokerConfirmedCount: number;
    demoSimulatedCount: number;
    unverifiedCount: number;
  };
  qualityControl: {
    qcStatus: 'PASS' | 'WARNING' | 'NEEDS_DATA';
    checks: Array<{
      name: string;
      status: 'PASS' | 'WARN' | 'FAIL' | 'PENDING';
      detail: string;
    }>;
  };
}

