import React, {useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Crop,
  FileImage,
  ImagePlus,
  RefreshCw,
  ScanLine,
  Search,
  ShieldAlert,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AiProviderId,
  GeneratedSignal,
  MarketConnectionStatus,
  MarketDataApiMode,
  MarketSymbol,
  MarketType,
  ScreenshotAnalysisResult,
  Timeframe,
} from '../types/trading';
import {apiRequest, ApiRequestError, syncServerTimerWindow} from '../utils/api';
import {screenshotResultToGeneratedSignal} from '../utils/signalAdapter';
import {soundEngine} from '../utils/soundEngine';
import {isDerivSyntheticSymbol} from '../../shared/marketLogos';
import {AISelectorModal} from './AISelectorModal';
import {FullScreenAnalysisExperience, type FullScreenPhase} from './FullScreenAnalysisExperience';
import {MarketDataApiSelectorModal} from './MarketDataApiSelectorModal';
import {MarketLogo} from './MarketLogo';

interface ScreenshotAnalyzerModalProps {
  open: boolean;
  token: string;
  marketStatus?: MarketConnectionStatus | null;
  onSignalCreated?: (signal: GeneratedSignal) => void;
  onFullscreenActiveChange?: (active: boolean) => void;
  onClose: () => void;
}

interface StreamProgressEvent {
  type: 'progress';
  step: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  totalSteps?: number;
  progress: number;
  label: string;
  detail: string;
  startedAt?: number;
  deadlineAt?: number;
  remainingMs?: number;
  releaseLocked?: boolean;
}

interface StreamResultEvent {
  type: 'result';
  analysis: ScreenshotAnalysisResult;
}

interface StreamErrorEvent {
  type: 'error';
  error: string;
  warningBn?: string;
}

const MAX_FILE_BYTES = 7 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const VERIFIED_LIVE_FALLBACK_MARKETS: MarketSymbol[] = [
  {symbol: 'EUR/USD', name: 'Euro / US Dollar', category: 'Forex'},
  {symbol: 'GBP/USD', name: 'British Pound / US Dollar', category: 'Forex'},
  {symbol: 'USD/JPY', name: 'US Dollar / Japanese Yen', category: 'Forex'},
  {symbol: 'AUD/USD', name: 'Australian Dollar / US Dollar', category: 'Forex'},
  {symbol: 'USD/CAD', name: 'US Dollar / Canadian Dollar', category: 'Forex'},
  {symbol: 'USD/CHF', name: 'US Dollar / Swiss Franc', category: 'Forex'},
  {symbol: 'NZD/USD', name: 'New Zealand Dollar / US Dollar', category: 'Forex'},
  {symbol: 'EUR/GBP', name: 'Euro / British Pound', category: 'Forex'},
  {symbol: 'EUR/JPY', name: 'Euro / Japanese Yen', category: 'Forex'},
  {symbol: 'GBP/JPY', name: 'British Pound / Japanese Yen', category: 'Forex'},
  {symbol: 'AUD/JPY', name: 'Australian Dollar / Japanese Yen', category: 'Forex'},
  {symbol: 'EUR/AUD', name: 'Euro / Australian Dollar', category: 'Forex'},
  {symbol: 'XAU/USD', name: 'Gold Spot / US Dollar', category: 'Commodities'},
  {symbol: 'XAG/USD', name: 'Silver Spot / US Dollar', category: 'Commodities'},
  {symbol: 'BTC/USD', name: 'Bitcoin / US Dollar', category: 'Crypto'},
  {symbol: 'ETH/USD', name: 'Ethereum / US Dollar', category: 'Crypto'},
  {symbol: 'SOL/USD', name: 'Solana / US Dollar', category: 'Crypto'},
  {symbol: 'XRP/USD', name: 'Ripple / US Dollar', category: 'Crypto'},
  {symbol: 'R_100', name: 'Volatility 100 Index (Deriv 24/7)', category: 'Synthetic (24/7)', source: 'DERIV', venue: 'DERIV_SYNTHETIC'},
  {symbol: 'R_75', name: 'Volatility 75 Index (Deriv 24/7)', category: 'Synthetic (24/7)', source: 'DERIV', venue: 'DERIV_SYNTHETIC'},
  {symbol: '1HZ100V', name: 'Volatility 100 (1s) Index (Deriv 24/7)', category: 'Synthetic (24/7)', source: 'DERIV', venue: 'DERIV_SYNTHETIC'},
  {symbol: 'BOOM1000', name: 'Boom 1000 Index (Deriv 24/7)', category: 'Synthetic (24/7)', source: 'DERIV', venue: 'DERIV_SYNTHETIC'},
  {symbol: 'CRASH1000', name: 'Crash 1000 Index (Deriv 24/7)', category: 'Synthetic (24/7)', source: 'DERIV', venue: 'DERIV_SYNTHETIC'},
  {symbol: 'JD100', name: 'Jump 100 Index (Deriv 24/7)', category: 'Synthetic (24/7)', source: 'DERIV', venue: 'DERIV_SYNTHETIC'},
  {symbol: 'stpRNG', name: 'Step Index (Deriv 24/7)', category: 'Synthetic (24/7)', source: 'DERIV', venue: 'DERIV_SYNTHETIC'},
];

const CURATED_QUOTEX_OTC_MARKETS: MarketSymbol[] = [
  {
    symbol: 'AUTO-DETECT FROM SCREENSHOT (OTC)',
    name: 'Auto-read Quotex OTC pair directly from chart image',
    category: 'Forex',
    marketType: 'OTC',
    venue: 'QUOTEX_OTC',
    isOtc: true,
  },
  {symbol: 'EUR/USD (OTC)', name: 'Euro / US Dollar (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'GBP/USD (OTC)', name: 'British Pound / US Dollar (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/JPY (OTC)', name: 'US Dollar / Japanese Yen (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'AUD/CAD (OTC)', name: 'Australian Dollar / Canadian Dollar (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'AUD/NZD (OTC)', name: 'Australian Dollar / New Zealand Dollar (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'EUR/GBP (OTC)', name: 'Euro / British Pound (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'EUR/JPY (OTC)', name: 'Euro / Japanese Yen (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'GBP/JPY (OTC)', name: 'British Pound / Japanese Yen (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/CHF (OTC)', name: 'US Dollar / Swiss Franc (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/CAD (OTC)', name: 'US Dollar / Canadian Dollar (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/BDT (OTC)', name: 'US Dollar / Bangladeshi Taka (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/BRL (OTC)', name: 'US Dollar / Brazilian Real (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/INR (OTC)', name: 'US Dollar / Indian Rupee (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/PKR (OTC)', name: 'US Dollar / Pakistani Rupee (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/TRY (OTC)', name: 'US Dollar / Turkish Lira (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/ARS (OTC)', name: 'US Dollar / Argentine Peso (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'USD/MXN (OTC)', name: 'US Dollar / Mexican Peso (Quotex OTC)', category: 'Forex', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'BTC/USD (OTC)', name: 'Bitcoin / US Dollar (Quotex OTC)', category: 'Crypto', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'ETH/USD (OTC)', name: 'Ethereum / US Dollar (Quotex OTC)', category: 'Crypto', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
  {symbol: 'XAU/USD (OTC)', name: 'Gold / US Dollar (Quotex OTC)', category: 'Commodities', marketType: 'OTC', venue: 'QUOTEX_OTC', isOtc: true},
];

const TIMEFRAME_OPTIONS: Array<{id: Timeframe; label: string; short: string}> = [
  {id: '1min', label: '1 Minute', short: '1M'},
  {id: '5min', label: '5 Minutes', short: '5M'},
  {id: '15min', label: '15 Minutes', short: '15M'},
  {id: '30min', label: '30 Minutes', short: '30M'},
  {id: '1h', label: '1 Hour', short: '1H'},
  {id: '4h', label: '4 Hours', short: '4H'},
];

const EXPIRY_CHOICES = [
  {id: '1m', label: '1m'},
  {id: '3m', label: '3m'},
  {id: '5m', label: '5m'},
  {id: '10m', label: '10m'},
  {id: '15m', label: '15m'},
  {id: '30m', label: '30m'},
  {id: '1h', label: '1h'},
];

export const ScreenshotAnalyzerModal: React.FC<ScreenshotAnalyzerModalProps> = ({
  open,
  token,
  marketStatus,
  onSignalCreated,
  onFullscreenActiveChange,
  onClose,
}) => {
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const scanningRef = useRef(false);
  const cancelledRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  // 1. Screenshot upload state
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [mimeType, setMimeType] = useState<string>('image/png');
  const [zoom, setZoom] = useState<number>(1);
  const [cropMode, setCropMode] = useState(false);
  const [cropInset, setCropInset] = useState({top: 8, bottom: 8, left: 6, right: 6});

  // 2. Market selection state (Verified REAL/LIVE Quotex pairs + Quotex OTC AI Vision mode)
  const [marketMode, setMarketMode] = useState<MarketType>('REAL');
  const [markets, setMarkets] = useState<MarketSymbol[]>(VERIFIED_LIVE_FALLBACK_MARKETS);
  const [selectedMarket, setSelectedMarket] = useState<MarketSymbol | null>(null);
  const [marketDropdownOpen, setMarketDropdownOpen] = useState(false);
  const [marketSearch, setMarketSearch] = useState('');

  // 3. Timeframe & Expiry selection state (kept independent)
  const [selectedTimeframe, setSelectedTimeframe] = useState<Timeframe | null>(null);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('1m');

  // 4. Analysis progress & results
  const [scanning, setScanning] = useState(false);
  const [aiSelectorOpen, setAiSelectorOpen] = useState(false);
  const [pendingAiProvider, setPendingAiProvider] = useState<AiProviderId | null>(null);
  const [dataApiSelectorOpen, setDataApiSelectorOpen] = useState(false);
  const [activeAiFeedBadge, setActiveAiFeedBadge] = useState<string>('DUAL AI + LIVE FEED');
  const [fullScreenPhase, setFullScreenPhase] = useState<FullScreenPhase>('idle');
  const [progressStep, setProgressStep] = useState(0);
  const [progressPct, setProgressPct] = useState(0);
  const [analysisStartedAt, setAnalysisStartedAt] = useState<number | null>(null);
  const [analysisDeadlineAt, setAnalysisDeadlineAt] = useState<number | null>(null);
  const [progressLabel, setProgressLabel] = useState('MARKET DATA VALIDATION');
  const [progressDetail, setProgressDetail] = useState('Validating screenshot & live market pipeline...');
  const [result, setResult] = useState<ScreenshotAnalysisResult | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorWarningBn, setErrorWarningBn] = useState<string | null>(null);

  useEffect(() => {
    onFullscreenActiveChange?.(open && fullScreenPhase !== 'idle');
    return () => {
      onFullscreenActiveChange?.(false);
    };
  }, [open, fullScreenPhase, onFullscreenActiveChange]);

  // Load verified live markets (Zero OTC)
  useEffect(() => {
    if (!open) {
      cancelledRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      scanningRef.current = false;
      setScanning(false);
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setAiSelectorOpen(false);
      setDataApiSelectorOpen(false);
      setPendingAiProvider(null);
      setFullScreenPhase('idle');
      return;
    }
    cancelledRef.current = false;
    let active = true;
    apiRequest<{symbols: MarketSymbol[]}>('/api/market/symbols', {token})
      .then((res) => {
        if (!active || !Array.isArray(res.symbols)) return;
        const clean = res.symbols.filter(
          (m) =>
            m.symbol &&
            !m.symbol.toUpperCase().includes('OTC') &&
            !m.name.toUpperCase().includes('OTC'),
        );
        if (clean.length > 0) {
          setMarkets(clean);
        }
      })
      .catch(() => {
        // Keep curated fallback list silently
      });
    return () => {
      active = false;
      cancelledRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [open, token]);

  const filteredMarkets = useMemo(() => {
    const baseList = marketMode === 'OTC' ? CURATED_QUOTEX_OTC_MARKETS : markets;
    const q = marketSearch.trim().toUpperCase();
    if (!q) return baseList;
    return baseList.filter(
      (m) => m.symbol.toUpperCase().includes(q) || m.name.toUpperCase().includes(q),
    );
  }, [marketMode, markets, marketSearch]);

  const unifiedSignal = useMemo(
    () => (result ? screenshotResultToGeneratedSignal(result) : null),
    [result],
  );

  const handleFileSelected = (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setErrorWarningBn(null);
    setResult(null);
    setZoom(1);
    setCropMode(false);

    let resolvedMime = file.type === 'image/jpg' ? 'image/jpeg' : file.type;
    if (!ACCEPTED_TYPES.has(resolvedMime)) {
      const lowerName = (file.name || '').toLowerCase();
      if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) resolvedMime = 'image/jpeg';
      else if (lowerName.endsWith('.png')) resolvedMime = 'image/png';
      else if (lowerName.endsWith('.webp')) resolvedMime = 'image/webp';
    }

    if (!ACCEPTED_TYPES.has(resolvedMime)) {
      soundEngine.play('keyError');
      setErrorMsg('Please select a valid JPG, JPEG, PNG, or WEBP chart screenshot.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      soundEngine.play('keyError');
      setErrorMsg('Image exceeds the 7 MB limit. Please choose or crop a smaller screenshot.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawDataUrl) return;

      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          soundEngine.play('keyError');
          setErrorMsg('Unable to read image dimensions. Please select a valid PNG, JPEG, or WEBP screenshot.');
          return;
        }

        const maxDim = 1600;
        const needsResize = Math.max(w, h) > maxDim || rawDataUrl.length > 1_900_000;
        if (!needsResize) {
          soundEngine.play('click');
          setPreviewUrl(rawDataUrl);
          setFileName(file.name || 'chart_screenshot.png');
          setMimeType(resolvedMime);
          return;
        }

        const scale = Math.min(1, maxDim / Math.max(w, h));
        const outW = Math.max(64, Math.round(w * scale));
        const outH = Math.max(64, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          soundEngine.play('click');
          setPreviewUrl(rawDataUrl);
          setFileName(file.name || 'chart_screenshot.png');
          setMimeType(resolvedMime);
          return;
        }
        ctx.drawImage(img, 0, 0, outW, outH);
        const targetMime =
          resolvedMime === 'image/png' && rawDataUrl.length <= 2_400_000
            ? 'image/png'
            : resolvedMime === 'image/webp'
            ? 'image/webp'
            : 'image/jpeg';
        const normalizedUrl = canvas.toDataURL(targetMime, 0.92);
        soundEngine.play('click');
        setPreviewUrl(normalizedUrl);
        setFileName(file.name || 'chart_screenshot.png');
        setMimeType(targetMime);
      };
      img.onerror = () => {
        soundEngine.play('keyError');
        setErrorMsg('Could not decode selected screenshot file. Please try another chart image.');
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  };

  const applyCropToImage = () => {
    if (!previewUrl) return;
    const img = new Image();
    img.onload = () => {
      const sx = Math.round((cropInset.left / 100) * img.width);
      const sy = Math.round((cropInset.top / 100) * img.height);
      const sw = Math.max(40, Math.round(((100 - cropInset.left - cropInset.right) / 100) * img.width));
      const sh = Math.max(40, Math.round(((100 - cropInset.top - cropInset.bottom) / 100) * img.height));

      const maxDim = 1920;
      const scale = Math.min(1, maxDim / Math.max(sw, sh));
      const outW = Math.max(40, Math.round(sw * scale));
      const outH = Math.max(40, Math.round(sh * scale));

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);

      const outputMime = mimeType === 'image/webp' ? 'image/webp' : 'image/png';
      setPreviewUrl(canvas.toDataURL(outputMime, 0.92));
      setMimeType(outputMime);
      setCropMode(false);
      setZoom(1);
      setResult(null);
      soundEngine.play('click');
    };
    img.src = previewUrl;
  };

  const handleRemove = () => {
    soundEngine.play('click');
    setPreviewUrl(null);
    setFileName('');
    setResult(null);
    setErrorMsg(null);
    setErrorWarningBn(null);
    setZoom(1);
    setCropMode(false);
    if (galleryInputRef.current) galleryInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
  };

  const canAnalyze = Boolean(previewUrl && selectedMarket && selectedTimeframe && !scanning && !cropMode);

  const handleAnalyzeSignal = async (
    aiProvider: AiProviderId,
    marketDataApi: MarketDataApiMode,
    overrideMarketType?: MarketType,
  ) => {
    if (!previewUrl || !selectedMarket || !selectedTimeframe || scanningRef.current) return;
    cancelledRef.current = false;
    scanningRef.current = true;
    const activeMarketType: MarketType =
      overrideMarketType ??
      (marketMode === 'OTC' || selectedMarket.symbol.toUpperCase().includes('OTC') ? 'OTC' : 'REAL');
    const providerTitle =
      aiProvider === 'mix'
        ? 'GEMINI + CHATGPT MIX VISION'
        : aiProvider === 'chatgpt'
        ? 'CHATGPT VISION'
        : aiProvider === 'claude'
        ? 'CLAUDE AI VISION'
        : aiProvider === 'groq'
        ? 'GROQ AI VISION'
        : 'GEMINI VISION';
    const engineName =
      aiProvider === 'mix'
        ? 'GEMINI + CHATGPT MIX'
        : aiProvider === 'chatgpt'
        ? 'CHATGPT AI'
        : aiProvider === 'claude'
        ? 'CLAUDE AI'
        : aiProvider === 'groq'
        ? 'GROQ AI'
        : 'GEMINI AI';
    const dataApiLabel =
      activeMarketType === 'OTC'
        ? 'AI VISION OTC'
        : marketDataApi === 'quantex'
        ? 'QUANTEX API'
        : marketDataApi === 'twelve_data'
        ? 'TWELVE DATA'
        : 'QUANTEX + TWELVE DATA MIX';
    setActiveAiFeedBadge(`${providerTitle} · ${dataApiLabel}`);
    soundEngine.play('analysisStart');
    setScanning(true);
    const runStart = Date.now();
    let syncedStartedAt: number | null = runStart;
    let syncedDeadlineAt: number | null = runStart + 60_000;
    setAnalysisStartedAt(syncedStartedAt);
    setAnalysisDeadlineAt(syncedDeadlineAt);
    setFullScreenPhase('scanning');
    setProgressStep(0);
    setProgressPct(8);
    setProgressLabel(activeMarketType === 'OTC' ? `OTC CHART VISION · ${engineName}` : `MARKET DATA VALIDATION · ${engineName}`);
    setProgressDetail(
      activeMarketType === 'OTC'
        ? `Inspecting ${selectedMarket.symbol} (${selectedTimeframe}) Quotex OTC chart directly via ${providerTitle}...`
        : `Examining ${selectedMarket.symbol} (${selectedTimeframe}) chart visuals & ${dataApiLabel} via ${providerTitle}...`,
    );
    setErrorMsg(null);
    setErrorWarningBn(null);
    setResult(null);
    setDetailsExpanded(false);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), 75_000);

    try {
      const response = await fetch('/api/analyze-screenshot-stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          imageData: previewUrl,
          mimeType,
          marketType: activeMarketType,
          selectedMarket: selectedMarket.symbol,
          selectedTimeframe,
          overrideExpiry: selectedExpiry,
          aiProvider,
          marketDataApi: activeMarketType === 'OTC' ? undefined : marketDataApi,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errPayload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        throw new ApiRequestError(
          typeof errPayload.error === 'string' ? errPayload.error : `Analysis failed (${response.status})`,
          response.status,
          typeof errPayload.warningBn === 'string' ? errPayload.warningBn : undefined,
        );
      }

      let finalAnalysis: ScreenshotAnalysisResult | null = null;
      let streamError: StreamErrorEvent | null = null;
      let receivedStreamEvents = false;

      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const {done, value} = await reader.read();
          if (cancelledRef.current) {
            await reader.cancel().catch(() => {});
            break;
          }
          if (value) {
            buffer += decoder.decode(value, {stream: !done});
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              try {
                const ev = JSON.parse(trimmed) as StreamProgressEvent | StreamResultEvent | StreamErrorEvent;
                receivedStreamEvents = true;
                if (ev.type === 'progress') {
                  setProgressStep(Math.max(0, Math.min(6, ev.step - 1)));
                  setProgressPct(ev.progress);
                  setProgressLabel(ev.label);
                  setProgressDetail(ev.detail);
                  const nextWindow = syncServerTimerWindow(ev, syncedStartedAt, syncedDeadlineAt);
                  syncedStartedAt = nextWindow.startedAt;
                  syncedDeadlineAt = nextWindow.deadlineAt;
                  if (nextWindow.startedAt !== null) setAnalysisStartedAt(nextWindow.startedAt);
                  if (nextWindow.deadlineAt !== null) setAnalysisDeadlineAt(nextWindow.deadlineAt);
                } else if (ev.type === 'result') {
                  finalAnalysis = ev.analysis;
                } else if (ev.type === 'error') {
                  streamError = ev;
                }
              } catch {
                // Ignore partial line chunks
              }
            }
          }
          if (done) {
            const tail = buffer.trim();
            if (tail) {
              try {
                const ev = JSON.parse(tail) as StreamProgressEvent | StreamResultEvent | StreamErrorEvent;
                receivedStreamEvents = true;
                if (ev.type === 'progress') {
                  setProgressStep(Math.max(0, Math.min(6, ev.step - 1)));
                  setProgressPct(ev.progress);
                  setProgressLabel(ev.label);
                  setProgressDetail(ev.detail);
                  const nextWindow = syncServerTimerWindow(ev, syncedStartedAt, syncedDeadlineAt);
                  syncedStartedAt = nextWindow.startedAt;
                  syncedDeadlineAt = nextWindow.deadlineAt;
                  if (nextWindow.startedAt !== null) setAnalysisStartedAt(nextWindow.startedAt);
                  if (nextWindow.deadlineAt !== null) setAnalysisDeadlineAt(nextWindow.deadlineAt);
                } else if (ev.type === 'result') {
                  finalAnalysis = ev.analysis;
                } else if (ev.type === 'error') {
                  streamError = ev;
                }
              } catch {
                // Ignore partial tail
              }
            }
            break;
          }
        }
      }

      if (streamError) {
        throw new ApiRequestError(streamError.error, 502, streamError.warningBn);
      }

      if (!finalAnalysis && !cancelledRef.current) {
        if (receivedStreamEvents) {
          throw new ApiRequestError(
            'Screenshot analysis stream interrupted before completion. Please try again.',
            504,
            'সতর্কতা: স্ক্রিনশট বিশ্লেষণ মাঝপথে বিচ্ছিন্ন হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।',
          );
        }
        const jsonRes = await apiRequest<{analysis: ScreenshotAnalysisResult}>('/api/analyze-screenshot', {
          method: 'POST',
          token,
          timeoutMs: 75_000,
          body: {
            imageData: previewUrl,
            mimeType,
            marketType: activeMarketType,
            selectedMarket: selectedMarket.symbol,
            selectedTimeframe,
            overrideExpiry: selectedExpiry,
            aiProvider,
            marketDataApi: activeMarketType === 'OTC' ? undefined : marketDataApi,
          },
        });
        finalAnalysis = jsonRes.analysis;
      }

      if (cancelledRef.current) return;
      if (!finalAnalysis || !finalAnalysis.signal) {
        throw new Error('Analysis returned an incomplete result.');
      }

      if (finalAnalysis.signal === 'NO TRADE' && finalAnalysis.api_status === 'UNAVAILABLE') {
        throw new ApiRequestError(
          finalAnalysis.reason ||
            `Selected ${dataApiLabel} returned unavailable or invalid market data.`,
          503,
          finalAnalysis.warning_bn,
        );
      }

      setProgressStep(6);
      setProgressPct(100);
      soundEngine.play('scanComplete');
      setResult(finalAnalysis);
      const historyItem = screenshotResultToGeneratedSignal(finalAnalysis);
      if (
        !finalAnalysis.isOtc &&
        (historyItem.direction === 'CALL' || historyItem.direction === 'PUT') &&
        historyItem.entryPrice > 0
      ) {
        onSignalCreated?.(historyItem);
      }
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setFullScreenPhase('result');
    } catch (err) {
      if (cancelledRef.current) return;
      soundEngine.play('keyError');
      if (err instanceof DOMException && err.name === 'AbortError') {
        setErrorMsg('Screenshot analysis timed out before completing the 60-second analysis window. Please try again.');
        setErrorWarningBn(
          'সতর্কতা: ৬০ সেকেন্ডের মধ্যে স্ক্রিনশট বিশ্লেষণ সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
        );
      } else if (err instanceof ApiRequestError) {
        setErrorMsg(err.message);
        setErrorWarningBn(
          err.warningBn ||
            'সতর্কতা: স্ক্রিনশট বিশ্লেষণ সম্পন্ন করা যায়নি। পরিষ্কার চার্ট দিয়ে আবার চেষ্টা করুন।',
        );
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Screenshot analysis failed.');
        setErrorWarningBn('সতর্কতা: স্ক্রিনশট বিশ্লেষণ ব্যর্থ হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।');
      }
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setFullScreenPhase('error');
    } finally {
      clearTimeout(timeoutId);
      abortControllerRef.current = null;
      scanningRef.current = false;
      setScanning(false);
    }
  };

  const handleCloseFullScreen = () => {
    cancelledRef.current = true;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    scanningRef.current = false;
    setScanning(false);
    setAnalysisStartedAt(null);
    setAnalysisDeadlineAt(null);
    setFullScreenPhase('idle');
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{opacity: 0}}
          animate={{opacity: 1}}
          exit={{opacity: 0}}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#0d0205]/64 backdrop-blur-sm p-0 sm:p-4"
        >
          <motion.div
            initial={{opacity: 0, scale: 0.95, y: 20}}
            animate={{opacity: 1, scale: 1, y: 0}}
            exit={{opacity: 0, scale: 0.95, y: 20}}
            transition={{duration: 0.22, ease: [0.16, 1, 0.3, 1]}}
            className="ra-glass w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 max-h-[93dvh] overflow-y-auto space-y-4"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3">
              <div>
                <span className="text-[11px] font-mono-tabular uppercase tracking-widest text-red-400">
                  DUAL AI VISION + QUANTEX · BINANCE · TWELVE DATA
                </span>
                <h2 className="font-display text-2xl font-bold tracking-wide text-white leading-none">
                  SCREENSHOT ANALYZER
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close screenshot analyzer"
                onClick={() => {
                  cancelledRef.current = true;
                  soundEngine.play('popupClose');
                  onClose();
                }}
                className="w-11 h-11 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Hidden File Inputs */}
            <input
              ref={galleryInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => handleFileSelected(e.target.files?.[0])}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => handleFileSelected(e.target.files?.[0])}
            />

            {/* ===================================================================== */}
            {/* 1. SCREENSHOT UPLOAD — TOP SECTION                                     */}
            {/* ===================================================================== */}
            <section className="rounded-2xl bg-black/55 border border-red-500/30 p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono-tabular uppercase tracking-wider text-red-400 font-semibold">
                  1. Upload Chart Screenshot
                </span>
                <span className="text-[11px] text-zinc-400">JPG · PNG · WEBP</span>
              </div>

              {!previewUrl ? (
                <motion.div
                  initial={{opacity: 0, y: 6}}
                  animate={{opacity: 1, y: 0}}
                  className="rounded-2xl border border-dashed border-red-500/45 bg-black/60 p-5 text-center space-y-3.5"
                >
                  <div className="w-14 h-14 rounded-2xl bg-red-600/20 border border-red-500/40 flex items-center justify-center mx-auto">
                    <ImagePlus className="w-7 h-7 text-red-400" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-white">Select or Capture Trading Chart</p>
                    <p className="text-xs text-zinc-400 mt-1">
                      AI inspects your screenshot &amp; verifies live candles for your selected market below.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.play('click');
                        galleryInputRef.current?.click();
                      }}
                      className="ra-btn-3d-red min-h-[44px] rounded-xl text-xs font-bold text-white flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <ImagePlus className="w-4 h-4" />
                      <span>Upload Screenshot</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.play('click');
                        cameraInputRef.current?.click();
                      }}
                      className="ra-btn-3d-dark min-h-[44px] rounded-xl text-xs font-bold text-white flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Camera className="w-4 h-4 text-red-400" />
                      <span>Use Camera</span>
                    </button>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  initial={{opacity: 0, scale: 0.97}}
                  animate={{opacity: 1, scale: 1}}
                  className="space-y-3"
                >
                  {/* Filename + Zoom/Crop bar */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0 max-w-[58%]">
                      <FileImage className="w-4 h-4 text-red-400 shrink-0" />
                      <span className="font-mono-tabular text-xs text-zinc-200 truncate" title={fileName}>
                        {fileName}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label="Zoom out screenshot"
                        onClick={() => setZoom((z) => Math.max(1, Number((z - 0.25).toFixed(2))))}
                        className="w-9 h-9 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Zoom in screenshot"
                        onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                        className="w-9 h-9 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={scanning}
                        onClick={() => {
                          soundEngine.play('click');
                          setCropMode((c) => !c);
                        }}
                        className={`h-9 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                          cropMode
                            ? 'bg-red-600 text-white'
                            : 'bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200'
                        }`}
                      >
                        <Crop className="w-3.5 h-3.5" />
                        <span>{cropMode ? 'Cancel' : 'Crop'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Preview Image */}
                  <div className="relative rounded-2xl overflow-auto border border-red-500/35 bg-black max-h-60 flex items-center justify-center">
                    <div className="relative inline-block">
                      <img
                        src={previewUrl}
                        alt="Uploaded trading chart preview"
                        className="max-h-56 w-auto object-contain transition-transform duration-150 origin-center"
                        style={{transform: `scale(${zoom})`}}
                      />
                      {cropMode && (
                        <div
                          className="absolute border-2 border-red-400 bg-red-500/10 pointer-events-none"
                          style={{
                            top: `${cropInset.top}%`,
                            bottom: `${cropInset.bottom}%`,
                            left: `${cropInset.left}%`,
                            right: `${cropInset.right}%`,
                            boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.58)',
                          }}
                        />
                      )}
                    </div>
                  </div>

                  {/* Crop Sliders when active */}
                  {cropMode && (
                    <div className="rounded-xl bg-black/75 border border-red-500/30 p-3 space-y-2 text-xs">
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-zinc-400">
                          Top ({cropInset.top}%)
                          <input
                            type="range"
                            min={0}
                            max={40}
                            value={cropInset.top}
                            onChange={(e) => setCropInset((p) => ({...p, top: Number(e.target.value)}))}
                            className="w-full accent-red-500"
                          />
                        </label>
                        <label className="text-zinc-400">
                          Bottom ({cropInset.bottom}%)
                          <input
                            type="range"
                            min={0}
                            max={40}
                            value={cropInset.bottom}
                            onChange={(e) => setCropInset((p) => ({...p, bottom: Number(e.target.value)}))}
                            className="w-full accent-red-500"
                          />
                        </label>
                        <label className="text-zinc-400">
                          Left ({cropInset.left}%)
                          <input
                            type="range"
                            min={0}
                            max={40}
                            value={cropInset.left}
                            onChange={(e) => setCropInset((p) => ({...p, left: Number(e.target.value)}))}
                            className="w-full accent-red-500"
                          />
                        </label>
                        <label className="text-zinc-400">
                          Right ({cropInset.right}%)
                          <input
                            type="range"
                            min={0}
                            max={40}
                            value={cropInset.right}
                            onChange={(e) => setCropInset((p) => ({...p, right: Number(e.target.value)}))}
                            className="w-full accent-red-500"
                          />
                        </label>
                      </div>
                      <button
                        type="button"
                        onClick={applyCropToImage}
                        className="ra-btn-3d-red w-full h-10 rounded-xl text-xs font-bold text-white flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Apply Crop</span>
                      </button>
                    </div>
                  )}

                  {/* Replace Screenshot & Remove Screenshot */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      disabled={scanning}
                      onClick={() => {
                        soundEngine.play('click');
                        galleryInputRef.current?.click();
                      }}
                      className="ra-btn-3d-dark min-h-[44px] rounded-xl text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Replace Screenshot</span>
                    </button>
                    <button
                      type="button"
                      disabled={scanning}
                      onClick={handleRemove}
                      className="min-h-[44px] rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/35 text-xs font-semibold text-red-300 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove Screenshot</span>
                    </button>
                  </div>
                </motion.div>
              )}
            </section>

            {/* ===================================================================== */}
            {/* 2. MARKET SELECTION — REAL SPOT OR QUOTEX OTC (AI VISION)             */}
            {/* ===================================================================== */}
            <section className="rounded-2xl bg-black/55 border border-white/10 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                <span className="font-mono-tabular uppercase tracking-wider text-red-400 font-semibold">
                  2. {marketMode === 'OTC' ? 'Select Quotex OTC Pair' : 'Select Real Market Pair'}
                </span>
                <span
                  className={`text-[11px] font-medium ${
                    marketMode === 'OTC' ? 'text-amber-300' : 'text-emerald-400'
                  }`}
                >
                  {marketMode === 'OTC' ? 'Quotex OTC · Chart Vision AI' : 'Verified Spot Markets · Live Feed'}
                </span>
              </div>

              {/* Real Spot vs Quotex OTC (AI Vision) Mode Toggle */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    soundEngine.play('click');
                    if (marketMode !== 'REAL') {
                      setMarketMode('REAL');
                      setSelectedMarket(null);
                      setMarketSearch('');
                      setMarketDropdownOpen(false);
                    }
                  }}
                  className={`min-h-[38px] px-2.5 rounded-xl text-[11px] font-mono-tabular font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                    marketMode === 'REAL'
                      ? 'bg-red-600 text-white border-red-400/75 shadow-[0_0_14px_rgba(220,38,38,0.4)]'
                      : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-zinc-300'
                  }`}
                >
                  Live Real Market
                </button>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    soundEngine.play('click');
                    if (marketMode !== 'OTC') {
                      setMarketMode('OTC');
                      setSelectedMarket(CURATED_QUOTEX_OTC_MARKETS[0]);
                      setMarketSearch('');
                      setMarketDropdownOpen(false);
                    }
                  }}
                  className={`min-h-[38px] px-2.5 rounded-xl text-[11px] font-mono-tabular font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                    marketMode === 'OTC'
                      ? 'bg-red-600 text-white border-red-400/75 shadow-[0_0_14px_rgba(220,38,38,0.4)]'
                      : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-zinc-300'
                  }`}
                >
                  Quotex OTC (AI Vision)
                </button>
              </div>



              <button
                type="button"
                disabled={scanning}
                onClick={() => {
                  soundEngine.play('click');
                  setMarketDropdownOpen((v) => !v);
                }}
                className={`w-full min-h-[52px] px-3.5 rounded-xl border flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                  selectedMarket
                    ? 'bg-red-950/25 border-red-500/45 text-white'
                    : 'bg-white/[0.04] hover:bg-white/[0.07] border-white/15 text-zinc-300'
                }`}
              >
                {selectedMarket ? (
                  <div className="flex items-center gap-3 min-w-0">
                    <MarketLogo symbol={selectedMarket.symbol} size="md" />
                    <div className="min-w-0">
                      <span className="font-mono-tabular text-sm font-bold text-white block leading-tight">
                        {selectedMarket.symbol}
                      </span>
                      <span className="text-[11px] text-zinc-400 truncate block">{selectedMarket.name}</span>
                    </div>
                  </div>
                ) : (
                  <span className="text-xs text-zinc-400">
                    {marketMode === 'OTC'
                      ? 'Tap to pick Quotex OTC pair or Auto-Detect...'
                      : 'Tap to search & select a verified LIVE pair...'}
                  </span>
                )}
                <ChevronDown
                  className={`w-4 h-4 text-red-400 shrink-0 transition-transform ${
                    marketDropdownOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              <AnimatePresence>
                {marketDropdownOpen && (
                  <motion.div
                    initial={{opacity: 0, height: 0}}
                    animate={{opacity: 1, height: 'auto'}}
                    exit={{opacity: 0, height: 0}}
                    className="overflow-hidden rounded-xl bg-black/80 border border-red-500/30 p-2.5 space-y-2"
                  >
                    <div className="relative">
                      <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={marketSearch}
                        onChange={(e) => setMarketSearch(e.target.value)}
                        placeholder={
                          marketMode === 'OTC'
                            ? 'Search EUR/USD (OTC), USD/BDT (OTC)...'
                            : 'Search EUR/USD, Gold, BTC...'
                        }
                        className="w-full h-10 pl-9 pr-3 rounded-lg bg-white/[0.04] border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500"
                      />
                    </div>

                    <div className="max-h-52 overflow-y-auto space-y-1 pr-1">
                      {filteredMarkets.length === 0 ? (
                        <div className="text-center py-4 text-xs text-zinc-500">
                          {marketMode === 'OTC'
                            ? `No Quotex OTC pairs match "${marketSearch}".`
                            : `No verified LIVE pairs match "${marketSearch}".`}
                        </div>
                      ) : (
                        filteredMarkets.map((mkt) => {
                          const isSelected = selectedMarket?.symbol === mkt.symbol;
                          return (
                            <button
                              key={mkt.symbol}
                              type="button"
                              onClick={() => {
                                soundEngine.play('click');
                                setSelectedMarket(mkt);
                                setMarketDropdownOpen(false);
                                setMarketSearch('');
                              }}
                              className={`w-full min-h-[44px] px-3 py-2 rounded-lg flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-red-600/30 border border-red-500/60 text-white'
                                  : 'hover:bg-white/[0.06] border border-transparent text-zinc-200'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <MarketLogo symbol={mkt.symbol} size="sm" />
                                <div className="min-w-0">
                                  <span className="font-mono-tabular text-xs font-bold block truncate">
                                    {mkt.symbol}
                                  </span>
                                  <span className="text-[11px] text-zinc-400 block truncate">{mkt.name}</span>
                                </div>
                              </div>
                              {isSelected && <Check className="w-4 h-4 text-red-400 shrink-0" />}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </section>

            {/* ===================================================================== */}
            {/* 3. TIMEFRAME SELECTION — BELOW MARKET SELECTION                        */}
            {/* ===================================================================== */}
            <section className="rounded-2xl bg-black/55 border border-white/10 p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono-tabular uppercase tracking-wider text-red-400 font-semibold">
                  3. Select Timeframe
                </span>
                {selectedTimeframe && (
                  <span className="font-mono-tabular text-[11px] text-white font-semibold">
                    {TIMEFRAME_OPTIONS.find((t) => t.id === selectedTimeframe)?.label}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {TIMEFRAME_OPTIONS.map((tf) => {
                  const active = selectedTimeframe === tf.id;
                  return (
                    <button
                      key={tf.id}
                      type="button"
                      disabled={scanning}
                      onClick={() => {
                        soundEngine.play('click');
                        setSelectedTimeframe(tf.id);
                      }}
                      className={`min-h-[44px] px-3 rounded-xl flex items-center justify-between text-xs font-semibold transition-all cursor-pointer ${
                        active
                          ? 'bg-red-600 text-white border border-red-400/70 shadow-[0_0_16px_rgba(220,38,38,0.45)]'
                          : 'bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-zinc-300'
                      }`}
                    >
                      <span>{tf.label}</span>
                      <span className="font-mono-tabular text-[10px] opacity-80">{tf.short}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* ===================================================================== */}
            {/* 4. EXPIRY SELECTION — KEPT INDEPENDENT FROM TIMEFRAME                 */}
            {/* ===================================================================== */}
            <section className="rounded-2xl bg-black/55 border border-white/10 p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono-tabular uppercase tracking-wider text-red-400 font-semibold">
                  4. Select Trade Expiry
                </span>
                <span className="font-mono-tabular text-[11px] text-white font-semibold">
                  {selectedExpiry}
                </span>
              </div>

              <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
                {EXPIRY_CHOICES.map((exp) => {
                  const active = selectedExpiry === exp.id;
                  return (
                    <button
                      key={exp.id}
                      type="button"
                      disabled={scanning}
                      onClick={() => {
                        soundEngine.play('click');
                        setSelectedExpiry(exp.id);
                      }}
                      className={`min-h-[38px] px-2 rounded-xl text-xs font-mono-tabular font-semibold transition-all cursor-pointer ${
                        active
                          ? 'bg-red-600 text-white border border-red-400/70 shadow-[0_0_14px_rgba(220,38,38,0.45)]'
                          : 'bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-zinc-300'
                      }`}
                    >
                      {exp.label}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* ===================================================================== */}
            {/* 5. ANALYZE SIGNAL BUTTON                                               */}
            {/* ===================================================================== */}
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={!canAnalyze}
                onClick={() => {
                  soundEngine.play('popupOpen');
                  setAiSelectorOpen(true);
                }}
                className="ra-btn-3d-red w-full h-13 rounded-2xl font-display text-xl font-bold tracking-wider text-white flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <ScanLine className={`w-5 h-5 ${scanning ? 'animate-spin' : ''}`} />
                <span>{scanning ? 'ANALYZING LIVE DATA...' : 'ANALYZE SIGNAL'}</span>
              </button>

              {!previewUrl || !selectedMarket || !selectedTimeframe ? (
                <p className="text-[11px] text-zinc-400 text-center">
                  {marketMode === 'OTC'
                    ? 'Select Quotex OTC screenshot, pair (or Auto-Detect), and timeframe to analyze.'
                    : 'Select screenshot, verified LIVE market pair, and timeframe to activate analysis.'}
                </p>
              ) : null}
            </div>

            {/* Inline error banner only if validation failed before opening full-screen */}
            {errorMsg && fullScreenPhase === 'idle' && (
              <div className="space-y-2.5">
                <div className="rounded-2xl bg-red-500/15 border border-red-500/40 p-3.5 flex items-start gap-2.5 text-xs text-red-200">
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
                {errorWarningBn && (
                  <div className="rounded-2xl bg-red-950/40 border border-red-500/40 p-3 flex items-start gap-2.5 text-xs text-red-100">
                    <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    <span>{errorWarningBn}</span>
                  </div>
                )}
              </div>
            )}
          </motion.div>

          {/* True Full-Screen Animation & Full-Screen Signal Result */}
          {selectedMarket && selectedTimeframe && (
            <FullScreenAnalysisExperience
              open={open && fullScreenPhase !== 'idle'}
              phase={fullScreenPhase === 'idle' ? 'scanning' : fullScreenPhase}
              symbol={selectedMarket.symbol}
              timeframe={selectedTimeframe}
              progress={progressPct}
              stepLabel={progressLabel}
              stepDetail={progressDetail}
              liveFeedBadge={activeAiFeedBadge}
              currentStepIndex={progressStep}
              totalSteps={7}
              startedAt={analysisStartedAt}
              deadlineAt={analysisDeadlineAt}
              maxDurationSec={60}
              candles={result?.recent_candles}
              signal={unifiedSignal}
              errorMessage={errorMsg}
              errorWarningBn={errorWarningBn}
              backLabel="Screenshot Analyzer"
              isScreenshotAnalysis={true}
              onRetry={() => {
                setErrorMsg(null);
                setErrorWarningBn(null);
                setAnalysisStartedAt(null);
                setAnalysisDeadlineAt(null);
                setFullScreenPhase('idle');
                setAiSelectorOpen(true);
              }}
              onClose={handleCloseFullScreen}
              extraContent={
                result ? (
                  <div className="space-y-3">
                    {/* Candle Close Confirmation Banner */}
                    {result.candle_confirmation && (
                      <div
                        className={`rounded-2xl p-3.5 border flex items-center justify-between gap-2.5 text-xs ${
                          result.candle_confirmation.status === 'CONFIRMED'
                            ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-100'
                            : result.candle_confirmation.status === 'POTENTIAL'
                            ? 'bg-amber-950/35 border-amber-500/40 text-amber-100'
                            : 'bg-zinc-900/60 border-white/10 text-zinc-300'
                        }`}
                      >
                        <div>
                          <span className="font-mono-tabular text-[11px] font-bold block">
                            {result.candle_confirmation.headline}
                          </span>
                          <span className="text-[11px] opacity-90">{result.candle_confirmation.entryTimingNote}</span>
                        </div>
                        {result.candle_confirmation.status === 'POTENTIAL' && (
                          <span className="font-mono-tabular font-bold text-amber-300 shrink-0 inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" />
                            {result.candle_confirmation.remainingSeconds}s
                          </span>
                        )}
                      </div>
                    )}

                    {/* Candlestick & Chart Pattern Correlation */}
                    {result.candlestick_patterns && (
                      <div className="rounded-2xl bg-black/55 border border-red-500/25 p-3.5 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
                          <span className="font-mono-tabular uppercase tracking-wider text-red-400 font-semibold text-[11px]">
                            Candlestick &amp; Pattern Match
                          </span>
                          <span
                            className={`font-mono-tabular text-[11px] font-bold ${
                              result.candlestick_patterns.pattern_parity === 'ALIGNED'
                                ? 'text-emerald-400'
                                : result.candlestick_patterns.pattern_parity === 'CONFLICT'
                                ? 'text-amber-300'
                                : 'text-zinc-200'
                            }`}
                          >
                            {result.candlestick_patterns.pattern_parity === 'VISION_ONLY'
                              ? 'OTC VISION PARITY'
                              : `${result.candlestick_patterns.pattern_parity} PARITY`}
                          </span>
                        </div>
                        <p className="text-[11px] text-zinc-200 leading-relaxed">
                          {result.candlestick_patterns.pattern_summary}
                        </p>
                        {result.candlestick_patterns.matched_patterns.length > 0 && (
                          <div className="flex justify-between gap-3">
                            <span className="text-zinc-400 shrink-0">Matched Patterns</span>
                            <span className="text-emerald-300 font-semibold text-right">
                              {result.candlestick_patterns.matched_patterns.join(' · ')}
                            </span>
                          </div>
                        )}
                        {result.candlestick_patterns.screenshot_patterns.length > 0 && (
                          <div className="flex justify-between gap-3">
                            <span className="text-zinc-400 shrink-0">Screenshot Patterns</span>
                            <span className="text-white text-right">
                              {result.candlestick_patterns.screenshot_patterns.join(' · ')}
                            </span>
                          </div>
                        )}
                        {result.candlestick_patterns.live_patterns.length > 0 && (
                          <div className="flex justify-between gap-3">
                            <span className="text-zinc-400 shrink-0">Live OHLC Patterns</span>
                            <span className="text-zinc-200 text-right">
                              {result.candlestick_patterns.live_patterns.join(' · ')}
                            </span>
                          </div>
                        )}
                        {result.candlestick_patterns.recent_candles_visual.length > 0 && (
                          <div className="pt-1.5 border-t border-white/10 space-y-1">
                            <span className="text-zinc-400 text-[11px] block">
                              Visual Candle Sequence
                            </span>
                            <p className="text-[11px] text-zinc-300 font-mono-tabular leading-relaxed">
                              {result.candlestick_patterns.recent_candles_visual.join(' -> ')}
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Screenshot vs Live Comparison + Technical Summary */}
                    <div className="rounded-2xl bg-black/55 border border-white/10 p-3.5 space-y-2 text-xs">
                      {result.screenshot_comparison && (
                        <div className="pb-2 border-b border-white/10 text-[11px] text-zinc-200 leading-relaxed">
                          <strong className="text-red-400 block mb-0.5">Screenshot vs Live Data:</strong>
                          {result.screenshot_comparison}
                        </div>
                      )}
                      <div className="flex justify-between gap-3">
                        <span className="text-zinc-400 shrink-0">AI Engine</span>
                        <span className="text-emerald-300 font-semibold text-right font-mono-tabular">
                          {result.aiProviderLabel ||
                            (result.aiProvider === 'mix'
                              ? 'GEMINI + CHATGPT MIX'
                              : result.aiProvider === 'chatgpt'
                              ? 'CHATGPT AI'
                              : result.aiProvider === 'claude'
                              ? 'CLAUDE AI'
                              : result.aiProvider === 'groq'
                              ? 'GROQ AI'
                              : 'GEMINI AI')}
                          {result.aiModelUsed ? ` · ${result.aiModelUsed}` : ''}
                        </span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-zinc-400 shrink-0">Strategy</span>
                        <span className="text-white font-semibold text-right">
                          {result.strategy_used || 'Technical Engine'}
                        </span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-zinc-400 shrink-0">Trend</span>
                        <span className="text-white font-semibold text-right">{result.trend}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-zinc-400 shrink-0">Price Action</span>
                        <span className="text-white text-right">{result.price_action}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-zinc-400 shrink-0">Support</span>
                        <span className="text-emerald-300 text-right">{result.support}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-zinc-400 shrink-0">Resistance</span>
                        <span className="text-red-300 text-right">{result.resistance}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-zinc-400 shrink-0">Indicators</span>
                        <span className="text-zinc-200 text-right">{result.indicators}</span>
                      </div>
                      {result.screenshot_price && (
                        <div className="flex justify-between gap-3 font-mono-tabular">
                          <span className="text-zinc-400 shrink-0">Screenshot Price</span>
                          <span className="text-zinc-200 text-right">{result.screenshot_price}</span>
                        </div>
                      )}
                    </div>

                    {result.mixMarketComparison && (
                      <div className="rounded-2xl bg-black/55 border border-red-500/30 p-3.5 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular uppercase tracking-wider">
                          <span className="text-red-400 font-semibold">QUANTEX + TWELVE DATA MIX</span>
                          <span className="text-zinc-200 font-bold">
                            {result.mixMarketComparison.agreementStatus.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono-tabular text-[11px]">
                          <div className="rounded-xl bg-white/[0.03] border border-white/10 p-2">
                            <span className="text-zinc-400 block">QUANTEX</span>
                            <strong className="text-white">
                              {result.mixMarketComparison.quantex.livePrice} ·{' '}
                              {result.mixMarketComparison.quantex.recentBias}
                            </strong>
                          </div>
                          <div className="rounded-xl bg-white/[0.03] border border-white/10 p-2">
                            <span className="text-zinc-400 block">TWELVE DATA</span>
                            <strong className="text-white">
                              {result.mixMarketComparison.twelveData.livePrice} ·{' '}
                              {result.mixMarketComparison.twelveData.recentBias}
                            </strong>
                          </div>
                        </div>
                        {result.mixMarketComparison.disagreements.length > 0 && (
                          <p className="text-[11px] text-amber-200/95 leading-relaxed">
                            {result.mixMarketComparison.disagreements.join(' ')}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Technical Reasoning + Adaptive Explanation */}
                    <div className="rounded-2xl bg-black/45 border border-white/10 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => {
                          soundEngine.play('click');
                          setDetailsExpanded((v) => !v);
                        }}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-zinc-200 hover:bg-white/[0.03] cursor-pointer"
                      >
                        <span>Technical Reasons &amp; Adaptive Backtest Context</span>
                        {detailsExpanded ? (
                          <ChevronUp className="w-4 h-4 text-red-400" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-red-400" />
                        )}
                      </button>

                      {detailsExpanded && (
                        <div className="px-3.5 pb-3.5 pt-2 border-t border-white/10 space-y-2.5 text-xs">
                          <p className="text-zinc-200 leading-relaxed">{result.reason}</p>
                          <p className="text-zinc-400">{result.verification_note}</p>
                          {result.adaptive_confidence && (
                            <div className="rounded-xl bg-black/60 border border-white/10 p-2.5 text-[11px] text-zinc-300 space-y-1">
                              <div className="font-mono-tabular text-red-400 font-semibold">
                                Adaptive Engine ({result.adaptive_confidence.session} Session)
                              </div>
                              <div>{result.adaptive_confidence.explanation}</div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Comprehensive Warnings Banner */}
                    <div className="rounded-2xl bg-red-950/35 border border-red-500/40 p-3.5 flex items-start gap-2.5 text-xs text-red-100 leading-relaxed">
                      <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                      <span className="font-medium">{result.warning_bn}</span>
                    </div>

                    {result.warnings && result.warnings.length > 0 && (
                      <div className="space-y-1.5">
                        {result.warnings.map((w, idx) => (
                          <div
                            key={`${w.code}-${idx}`}
                            className={`rounded-xl px-3.5 py-2.5 border text-xs flex items-start gap-2.5 ${
                              w.severity === 'HIGH'
                                ? 'bg-red-950/35 border-red-500/40 text-red-100'
                                : w.severity === 'MEDIUM'
                                ? 'bg-amber-950/30 border-amber-500/35 text-amber-100'
                                : 'bg-white/[0.04] border-white/10 text-zinc-300'
                            }`}
                          >
                            <AlertTriangle
                              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                                w.severity === 'HIGH'
                                  ? 'text-red-400'
                                  : w.severity === 'MEDIUM'
                                  ? 'text-amber-400'
                                  : 'text-zinc-400'
                              }`}
                            />
                            <div>
                              <strong className="block text-[11px]">{w.title}</strong>
                              <span className="text-[11px] opacity-90">{w.message}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null
              }
            />
          )}

          {selectedMarket && selectedTimeframe && (
            <>
              <AISelectorModal
                open={aiSelectorOpen}
                symbol={selectedMarket.symbol}
                timeframe={selectedTimeframe}
                contextLabel="SCREENSHOT ANALYZER"
                token={token}
                openaiConfigured={marketStatus?.openaiConfigured}
                openaiStatus={marketStatus?.openai}
                onContinue={(chosenAi) => {
                  if (marketMode === 'OTC') {
                    setAiSelectorOpen(false);
                    setPendingAiProvider(null);
                    void handleAnalyzeSignal(chosenAi, 'quantex', 'OTC');
                    return;
                  }
                  if (isDerivSyntheticSymbol(selectedMarket.symbol)) {
                    setAiSelectorOpen(false);
                    setPendingAiProvider(null);
                    void handleAnalyzeSignal(chosenAi, 'quantex');
                    return;
                  }
                  setPendingAiProvider(chosenAi);
                  setAiSelectorOpen(false);
                  setDataApiSelectorOpen(true);
                }}
                onClose={() => setAiSelectorOpen(false)}
              />
              <MarketDataApiSelectorModal
                open={dataApiSelectorOpen}
                symbol={selectedMarket.symbol}
                timeframe={selectedTimeframe}
                selectedAiProvider={pendingAiProvider}
                contextLabel="SCREENSHOT ANALYZER"
                onBack={() => {
                  setDataApiSelectorOpen(false);
                  setAiSelectorOpen(true);
                }}
                onContinue={(chosenDataApi) => {
                  const chosenAi = pendingAiProvider;
                  setDataApiSelectorOpen(false);
                  setPendingAiProvider(null);
                  if (chosenAi) {
                    void handleAnalyzeSignal(chosenAi, chosenDataApi);
                  }
                }}
                onClose={() => {
                  setDataApiSelectorOpen(false);
                  setPendingAiProvider(null);
                }}
              />
            </>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
};
