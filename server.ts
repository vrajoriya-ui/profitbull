import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { marketEngine } from './server/marketEngine.ts';
import { algoEngine } from './server/algoEngine.ts';
import { liveMarketFetcher } from './server/liveMarketFetcher.ts';
import { angelBrokerService } from './server/angelBrokerService.ts';
import { angelAutoSessionManager } from './server/angelAutoSessionManager.ts';
import {
  ADMIN_PERSISTENT_SESSION_ID,
  disablePersistentBrokerSession,
  hydratePersistentSessionsOnBoot,
  savePersistentBrokerSession,
  setPersistentAutoTradeEnabled,
  startPersistentSessionWatchdog,
} from './server/persistentBrokerSessionService.ts';
import {
  subscriptionService,
  subscriptionEvents,
  normalizeMobileNumber,
  SubscriptionRealtimeEvent,
  RAZORPAY_BASE_LINK,
  UNAUTHORIZED_MOBILE_MSG,
  EXPIRED_SUBSCRIPTION_MSG,
} from './server/subscriptionService.ts';
import { tradeHistoryService } from './server/tradeHistoryService.ts';
import { getTodayTotalPnlIstFromFirestore } from './server/tradeHistoryFirestoreStore.ts';
import { getDb } from './server/db.ts';
import { foTradingEngine } from './server/foTradingEngine.ts';
import { sensexOptionsEngine } from './server/sensexOptionsEngine.ts';
import { highVolumeOptionsEngine } from './server/highVolumeOptionsEngine.ts';
import { directionalMomentumEngine } from './server/directionalMomentumEngine.ts';
import { precisionTradingEngine } from './server/precisionTradingEngine.ts';
import { nifty50SectorOptionsEngine } from './server/nifty50SectorOptionsEngine.ts';
import { gammaBlastEngine } from './server/gammaBlastEngine.ts';
import { autonomousTradingDaemon } from './server/autonomousTradingDaemon.ts';
import { hydrateWebhookAtrTslWatcherOnBoot } from './server/webhookAtrSlWatcher.ts';
import { tradingModeService } from './server/tradingModeService.ts';
import { drawdownTradeSettingsService } from './server/drawdownTradeSettingsService.ts';
import { systemTradingConfigService } from './server/systemTradingConfigService.ts';
import { combinedPnlService } from './server/combinedPnlService.ts';
import { profitLockMtmEngine } from './server/profitLockMtmEngine.ts';
import { adminTradingStrategyStore } from './server/adminTradingStrategyStore.ts';
import { manualTradeLimitsService } from './server/manualTradeLimitsService.ts';
import { integratedQualificationEngine } from './server/integratedQualificationEngine.ts';
import { brokerMarketDataService } from './server/brokerMarketDataService.ts';
import {
  FirestorePersistenceError,
  mergeAdminConsoleStateInFirestore,
  readAdminConsoleStateFromFirestore,
  readTradingStateFromFirestore,
  writeGlobalAdminSettingsToFirestore,
  writeTradingStateToFirestore,
} from './server/firebaseAdminFirestore.ts';
import { gcpStaticIpService } from './server/gcpStaticIpService.ts';
import { androidReleaseService } from './server/androidReleaseService.ts';
// PART A, PART B & PART D: Global Risk Protection & Engine Performance History / Auto-Pause
import {
  getGlobalRiskProtectionConfig,
  updateGlobalRiskProtectionConfig,
} from './server/globalRiskProtectionService.ts';
import {
  getEnginePerformanceSummary,
  setAutoPauseWeakEnginesEnabled,
  setEngineModeByAdmin,
  type EngineKey,
} from './server/enginePerformanceService.ts';
import { getAllActiveTradesSlSummary } from './server/brokerStopLossGuard.ts';
import {
  decideWeeklyRuleProposal,
  getWeeklyAnalysisSettings,
  listWeeklyRuleProposals,
  rollbackWeeklyRuleProposal,
  runWeeklyLossAnalysis,
  startWeeklyLossAnalysisScheduler,
  updateWeeklyAnalysisSettings,
} from './server/weeklyLossAnalysisService.ts';
import {
  createRateLimiter,
  encryptSensitivePayload,
  extractBearerToken,
  extractEventStreamToken,
} from './server/security.ts';
import {
  getSubscriberProxyPublic,
  saveSubscriberProxy,
  testSubscriberProxyAndReadiness,
  verifySubscriberProxyIp,
} from './server/subscriberProxyService.ts';
import {
  TRADINGVIEW_CHART_URL,
  enqueueWebhookTrade,
  getRecentWebhookLogs,
  getTradingViewWebhookConfig,
  handleIncomingTradingViewWebhook,
  parseTradingViewWebhookRawBody,
  resolveConfiguredTradingViewSecret,
  setTradingViewLiveExecution,
  verifyTradingViewSecretSync,
  warmTradingViewSecretCache,
} from './server/tradingViewWebhookService.ts';
import type { Request, Response, NextFunction } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  // Dev server must always run on port 3000; production honors PORT env var (default 8080 for Cloud Run)
  const PORT = isProd ? Number(process.env.PORT) || 8080 : 3000;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Zero-dependency Brotli / Gzip response compression (cuts JSON & bundle traffic by 75–85% on slow networks)
  app.use((req, res, next) => {
    if (
      req.method === 'HEAD' ||
      req.path.includes('/events')
    ) {
      return next();
    }
    const acceptEncoding = String(req.headers['accept-encoding'] || '').toLowerCase();
    const useBrotli = acceptEncoding.includes('br');
    const useGzip = !useBrotli && acceptEncoding.includes('gzip');
    if (!useBrotli && !useGzip) {
      return next();
    }

    const origSend = res.send.bind(res);

    const sendCompressed = (rawBuf: Buffer, contentType: string) => {
      if (
        res.headersSent ||
        res.statusCode === 204 ||
        res.statusCode === 304 ||
        res.getHeader('Content-Encoding') ||
        rawBuf.length < 1024
      ) {
        if (!res.getHeader('Content-Type')) {
          res.setHeader('Content-Type', contentType);
        }
        return origSend(rawBuf);
      }
      const lowerCt = String(res.getHeader('Content-Type') || contentType).toLowerCase();
      if (
        lowerCt.includes('text/event-stream') ||
        lowerCt.includes('application/zip') ||
        lowerCt.includes('image/png') ||
        lowerCt.includes('image/jpeg') ||
        lowerCt.includes('image/webp')
      ) {
        return origSend(rawBuf);
      }

      try {
        const compressed = useBrotli
          ? zlib.brotliCompressSync(rawBuf, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
            })
          : zlib.gzipSync(rawBuf, { level: 6 });

        if (compressed.length >= rawBuf.length) {
          return origSend(rawBuf);
        }
        if (!res.getHeader('Content-Type')) {
          res.setHeader('Content-Type', contentType);
        }
        res.setHeader('Content-Encoding', useBrotli ? 'br' : 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', compressed.length);
        return res.end(compressed);
      } catch {
        return origSend(rawBuf);
      }
    };

    res.json = ((body: any) => {
      const jsonStr = JSON.stringify(body);
      const buf = Buffer.from(jsonStr, 'utf8');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return sendCompressed(buf, 'application/json; charset=utf-8');
    }) as typeof res.json;

    next();
  });

  // Reusable weak-ETag conditional JSON responder (returns 0-byte 304 Not Modified when unchanged on 3G/4G/5G)
  const VOLATILE_ETAG_KEYS = new Set([
    'istTime',
    'lastRefreshTime',
    'lastHeartbeat',
    'latencyMs',
    'checkedAt',
    'lastCheckedAt',
    'updatedAt',
    'lastSyncTime',
  ]);
  const sendJsonWithEtag = (
    req: Request,
    res: Response,
    payload: unknown,
    cacheControl = 'private, no-cache'
  ) => {
    const hashableJson = JSON.stringify(payload, (key, value) =>
      VOLATILE_ETAG_KEYS.has(key) ? undefined : value
    );
    const etag = `W/"${crypto.createHash('sha1').update(hashableJson).digest('hex').slice(0, 16)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', cacheControl);
    res.removeHeader('Pragma');
    res.removeHeader('Expires');
    const ifNoneMatch = String(req.headers['if-none-match'] || '').trim();
    if (ifNoneMatch && ifNoneMatch === etag) {
      return res.status(304).end();
    }
    return res.json(payload);
  };

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });
  // Capture TradingView webhook body as raw UTF-8 text BEFORE express.json() so
  // Content-Type: text/plain, Unicode/Hindi messages, trailing commas, and minor whitespace
  // never trigger an unlogged Express 400 or empty req.body.
  app.use(
    ['/api/webhooks/tradingview', '/api/webhooks/tradingview/'],
    express.text({ type: '*/*', limit: '2mb' })
  );
  const jsonBodyParser = express.json({ limit: '2mb' });
  app.use((req, res, next) => {
    const cleanPath = req.path.replace(/\/+$/, '');
    if (cleanPath === '/api/webhooks/tradingview') {
      return next();
    }
    return jsonBodyParser(req, res, next);
  });

  const statusPollRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 180,
    keyPrefix: 'status',
  });
  const authRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyPrefix: 'auth',
  });
  const paymentRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    keyPrefix: 'payment',
  });
  const adminRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 180,
    keyPrefix: 'admin',
  });

  const extractDeviceIdHeader = (req: Request): string | null => {
    const raw = req.headers['x-device-id'];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    return null;
  };

  const requireAuthenticatedUser = (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    const auth = subscriptionService.authenticateToken(token, extractDeviceIdHeader(req));
    if (!auth.valid || !auth.session || !auth.payload) {
      return res.status(auth.errorCode === 'EMAIL_NOT_APPROVED' ? 403 : 401).json({
        success: false,
        errorCode: auth.errorCode || 'AUTH_REQUIRED',
        error: auth.errorMessage || 'Authentication required.',
      });
    }
    (req as any).authSession = auth.session;
    (req as any).authPayload = auth.payload;
    next();
  };

  const requireActiveSubscriptionOrAdmin = (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    const auth = subscriptionService.authenticateToken(token, extractDeviceIdHeader(req));
    if (!auth.valid || !auth.session) {
      return res.status(auth.errorCode === 'EMAIL_NOT_APPROVED' ? 403 : 401).json({
        success: false,
        errorCode: auth.errorCode || 'AUTH_REQUIRED',
        error: auth.errorMessage || 'Authentication required.',
      });
    }

    const level = auth.session.accessLevel;
    if (level === 'ADMIN_FULL') {
      (req as any).authSession = auth.session;
      return next();
    }
    if (level === 'ACTIVE_FULL') {
      if (auth.session.disclaimerAccepted === false) {
        return res.status(403).json({
          success: false,
          errorCode: 'DISCLAIMER_REQUIRED',
          latestDisclaimerVersion: auth.session.latestDisclaimerVersion || null,
          error:
            'Please read and accept the Share Market Trading Disclaimer before accessing the Subscriber Dashboard.',
        });
      }
      (req as any).authSession = auth.session;
      return next();
    }

    if (level === 'APPROVED_NO_SUBSCRIPTION') {
      return res.status(403).json({
        success: false,
        errorCode: 'SUBSCRIPTION_REQUIRED',
        error: EXPIRED_SUBSCRIPTION_MSG,
      });
    }

    if (level === 'APPROVED_EXPIRED') {
      return res.status(403).json({
        success: false,
        errorCode: 'SUBSCRIPTION_EXPIRED',
        error: EXPIRED_SUBSCRIPTION_MSG,
      });
    }

    return res.status(403).json({
      success: false,
      errorCode: 'EMAIL_NOT_APPROVED',
      error: UNAUTHORIZED_MOBILE_MSG,
    });
  };

  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    const auth = subscriptionService.authenticateToken(token, extractDeviceIdHeader(req));
    if (!auth.valid || !auth.session || !auth.payload) {
      return res.status(401).json({
        success: false,
        errorCode: auth.errorCode || 'AUTH_REQUIRED',
        error: auth.errorMessage || 'Admin authentication required.',
      });
    }
    if (auth.session.role !== 'ADMIN' || auth.session.accessLevel !== 'ADMIN_FULL') {
      return res.status(403).json({
        success: false,
        errorCode: 'ADMIN_FORBIDDEN',
        error: 'Administrator privileges are required to access this endpoint.',
      });
    }
    (req as any).authSession = auth.session;
    next();
  };

  // Public Health & Plans Endpoints (Cloud Run liveness/readiness + non-sensitive 24/7 daemon heartbeat)
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'OK',
      istTime: marketEngine.formatISTTime(marketEngine.getISTDate()),
      engine: 'NSE Smart Intraday Scanner v2.4',
      autonomousTrading: autonomousTradingDaemon.getPublicHealthSummary(),
    });
  });

  // Google Cloud Scheduler 24/7 Heartbeat & Automatic Recovery Endpoint (No user login session required)
  // Secured strictly via constant-time shared secret header X-Autonomous-Secret (fail-closed).
  app.post('/api/internal/autonomous-tick', adminRateLimiter, async (req, res) => {
    try {
      const configuredSecret = String(process.env.AUTONOMOUS_SCHEDULER_SECRET || '').trim();
      if (!configuredSecret) {
        return res.status(503).json({
          success: false,
          errorCode: 'SCHEDULER_SECRET_UNCONFIGURED',
          error:
            'AUTONOMOUS_SCHEDULER_SECRET is not configured in backend environment / Secret Manager.',
        });
      }

      const providedSecret = String(req.headers['x-autonomous-secret'] || '').trim();
      const expectedBuf = Buffer.from(configuredSecret, 'utf8');
      const providedBuf = Buffer.from(providedSecret, 'utf8');
      if (
        !providedSecret ||
        expectedBuf.length !== providedBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        return res.status(401).json({
          success: false,
          errorCode: 'UNAUTHORIZED_SCHEDULER_TICK',
          error: 'Invalid or missing X-Autonomous-Secret header.',
        });
      }

      const cycle = await autonomousTradingDaemon.runCycle('CLOUD_SCHEDULER');
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        cycle,
        daemon: autonomousTradingDaemon.getPublicHealthSummary(),
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Autonomous scheduler tick failed.',
      });
    }
  });

  // TradingView Webhook Endpoint — Jay-Ganesh Multisignal V3 (NSE:NIFTY, NSE:BANKNIFTY, BSE:SENSEX & MCX:NATURALGAS1!)
  // Supports both /api/webhooks/tradingview and /api/webhooks/tradingview/ plus text/plain & application/json.
  // Returns HTTP 200 immediately (<200ms) after validating payload & secret so TradingView never hits its 3s timeout,
  // then executes Scrip Master lookup, SmartAPI order placement, DB writes, and SL/TSL asynchronously in the background.
  app.post(
    ['/api/webhooks/tradingview', '/api/webhooks/tradingview/'],
    adminRateLimiter,
    (req, res) => {
      const ackStartedAt = Date.now();
      const rawInput = req.body;
      const headerSecret = req.headers['x-webhook-secret'];
      const querySecret = req.query?.secret;
      const contentType = String(req.headers['content-type'] || '');

      try {
        res.setHeader('Cache-Control', 'no-store');
        const parsed = parseTradingViewWebhookRawBody(rawInput);
        const payload = parsed.payload || {};
        const ackSymbol = String(payload.symbol || 'UNKNOWN').trim().slice(0, 48) || 'UNKNOWN';
        const ackSide =
          String((payload as any).side || payload.action || 'UNKNOWN').trim().toUpperCase().slice(0, 24) ||
          'UNKNOWN';
        const ackExchange = String(payload.exchange || 'AUTO').trim().slice(0, 24) || 'AUTO';

        if (parsed.parseMode === 'empty') {
          const ackMs = Date.now() - ackStartedAt;
          console.log(
            `[TV_WEBHOOK][ACK_REJECT] status=400 symbol=${ackSymbol} side=${ackSide} reason=EMPTY_PAYLOAD elapsedMs=${ackMs}`
          );
          return res.status(400).json({
            success: false,
            errorCode: 'EMPTY_WEBHOOK_PAYLOAD',
            error: 'Empty webhook payload received.',
          });
        }

        const providedSecret =
          (payload.secret !== undefined && String(payload.secret).trim() !== ''
            ? payload.secret
            : undefined) ??
          headerSecret ??
          querySecret ??
          '';

        const secretCheck = verifyTradingViewSecretSync(providedSecret);
        if (!secretCheck.ok) {
          const ackMs = Date.now() - ackStartedAt;
          console.log(
            `[TV_WEBHOOK][ACK_REJECT] status=${secretCheck.statusCode} symbol=${ackSymbol} side=${ackSide} reason=AUTH_REJECTED elapsedMs=${ackMs}`
          );
          return res.status(secretCheck.statusCode).json({
            success: false,
            errorCode: secretCheck.errorCode,
            error: secretCheck.error,
          });
        }

        // Send HTTP 200 OK IMMEDIATELY (<200ms) BEFORE Scrip Master, SmartAPI, DB, or SL/TSL calls
        const ackTimestamp = Date.now();
        res.status(200).json({
          status: 'received',
          symbol: ackSymbol,
          side: ackSide,
          timestamp: ackTimestamp,
        });
        console.log(
          `[TV_WEBHOOK][ACK_200] symbol=${ackSymbol} side=${ackSide} exchange=${ackExchange} parseMode=${parsed.parseMode} auth=${secretCheck.deferredAuth ? 'DEFERRED_BG' : 'SYNC_OK'} elapsedMs=${Date.now() - ackStartedAt} timestamp=${ackTimestamp}`
        );

        // Enqueue full trade pipeline into durable deduplicated background worker
        void enqueueWebhookTrade({
          rawInput,
          headerSecret,
          querySecret,
          contentType,
        }).catch((bgErr: unknown) => {
          const errMsg = bgErr instanceof Error ? bgErr.message : String(bgErr);
          console.error(
            `[TV_WEBHOOK][ERROR] symbol=${ackSymbol} side=${ackSide} exchange=${ackExchange} stage=QUEUE_ENQUEUE reason=${errMsg}`,
            bgErr
          );
        });
      } catch (err) {
        const ackMs = Date.now() - ackStartedAt;
        const errorMessage =
          err instanceof Error
            ? err.message
            : typeof err === 'object' && err !== null && 'code' in err
              ? String((err as any).code)
              : String(err);
        console.error(
          `[TV_WEBHOOK][ERROR] status=500 elapsedMs=${ackMs} stage=ACK_HANDLER reason=${errorMessage}`,
          err
        );
        if (!res.headersSent) {
          return res.status(500).json({
            success: false,
            error: errorMessage || 'TradingView webhook processing error.',
          });
        }
      }
    }
  );

  // Safe readiness probe for GET checks on the webhook URL (never exposes secrets)
  app.get(['/api/webhooks/tradingview', '/api/webhooks/tradingview/'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      success: true,
      endpoint: '/api/webhooks/tradingview',
      acceptedMethod: 'POST',
      status: 'READY',
      message:
        'TradingView webhook endpoint is active. Send an HTTP POST with JSON payload (secret, symbol, exchange, action, strategy, message, dryRun/dryrun).',
    });
  });

  // Authenticated Post-Deploy Static Outbound IP Verification Endpoint (for Cloud Run CI/CD & Admin scripts)
  app.get('/api/health/outbound-ip', adminRateLimiter, async (req, res) => {
    try {
      const configuredDeployToken = String(process.env.DEPLOY_VERIFY_TOKEN || '').trim();
      const providedDeployToken = String(req.headers['x-deploy-verify-token'] || '').trim();
      let authorized = false;

      if (configuredDeployToken && providedDeployToken) {
        const expectedBuf = Buffer.from(configuredDeployToken, 'utf8');
        const providedBuf = Buffer.from(providedDeployToken, 'utf8');
        if (
          expectedBuf.length === providedBuf.length &&
          crypto.timingSafeEqual(expectedBuf, providedBuf)
        ) {
          authorized = true;
        }
      }

      if (!authorized) {
        const token = extractBearerToken(req);
        const auth = subscriptionService.authenticateToken(token, extractDeviceIdHeader(req));
        if (
          auth.valid &&
          auth.session &&
          auth.session.role === 'ADMIN' &&
          auth.session.accessLevel === 'ADMIN_FULL'
        ) {
          authorized = true;
        }
      }

      if (!authorized) {
        return res.status(401).json({
          success: false,
          errorCode: 'AUTH_REQUIRED',
          error:
            'Administrator Bearer token or valid X-Deploy-Verify-Token header is required to verify outbound Static IP.',
        });
      }

      await angelBrokerService.verifyStaticOutboundIp(true);
      await angelBrokerService.verifyAngelNetworkReachability();
      foTradingEngine.syncStaticIpMismatchAlert();
      const report = angelBrokerService.getDeploymentVerificationReport();
      res.setHeader('Cache-Control', 'no-store');
      return res.status(report.verified ? 200 : 503).json({
        success: report.verified,
        report,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to verify deployed backend outbound static IP.',
      });
    }
  });

  // Google Play / Android Trusted Web Activity (TWA) Public Endpoints
  app.get('/.well-known/assetlinks.json', (req, res) => {
    const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const payload = androidReleaseService.buildAssetLinksPayload(requestHost);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(payload);
  });

  app.get('/privacy-policy', (req, res) => {
    const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(androidReleaseService.renderPrivacyPolicyHtml(requestHost));
  });

  app.get('/account-deletion', (req, res) => {
    const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(androidReleaseService.renderAccountDeletionHtml(requestHost));
  });

  if (!isProd) {
    app.get('/manifest.webmanifest', (req, res) => {
      const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.json(androidReleaseService.buildPwaManifest(requestHost));
    });
  }

  app.get('/api/subscriptions/plans', (req, res) => {
    return sendJsonWithEtag(
      req,
      res,
      {
        plans: subscriptionService.getPlans(),
        razorpayBaseLink: RAZORPAY_BASE_LINK,
      },
      'public, max-age=180, stale-while-revalidate=300'
    );
  });

  app.get('/api/invite/:code', statusPollRateLimiter, (req, res) => {
    const code = String(req.params.code || '');
    const trackClick = req.query.track !== '0';
    const invite = subscriptionService.resolvePublicInviteLink(code, trackClick);
    if (!invite) {
      return res.status(404).json({
        success: false,
        error: 'This subscriber invite link is invalid or has been paused by the Administrator.',
      });
    }
    res.json({ success: true, invite });
  });

  // Authentication & Admin-Controlled Mobile Access Endpoints (OTP-based approval removed)
  app.post('/api/auth/mobile-status', statusPollRateLimiter, (req, res) => {
    try {
      const { email, mobileNumber, identifier } = req.body || {};
      const status = subscriptionService.checkMobileApprovalStatus({
        email,
        mobileNumber,
        identifier,
      });
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.json({ success: true, ...status });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Unable to verify mobile number status.',
      });
    }
  });

  // Real-time SSE stream for subscriber Admin-approval & subscription updates
  app.get('/api/auth/mobile-events', statusPollRateLimiter, (req, res) => {
    try {
      const rawMobile = String(req.query?.mobileNumber || '').trim();
      const cleanMobile = normalizeMobileNumber(rawMobile);
      if (!cleanMobile) {
        return res.status(400).json({ success: false, error: 'Valid mobileNumber is required.' });
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const pushSnapshot = (reason: string) => {
        if (res.writableEnded) return;
        try {
          const status = subscriptionService.checkMobileApprovalStatus({
            mobileNumber: cleanMobile,
          });
          res.write(
            `event: status\ndata: ${JSON.stringify({
              reason,
              ...status,
              timestamp: new Date().toISOString(),
            })}\n\n`
          );
        } catch {
          // Ignore transient DB read errors on stream tick
        }
      };

      pushSnapshot('connected');

      const onRealtimeChange = (evt: SubscriptionRealtimeEvent) => {
        if (evt.mobileNumber && evt.mobileNumber === cleanMobile) {
          pushSnapshot(evt.type);
        }
      };

      subscriptionEvents.on('change', onRealtimeChange);
      const keepAlive = setInterval(() => {
        if (!res.writableEnded) {
          res.write(': keepalive\n\n');
        }
      }, 20_000);

      req.on('close', () => {
        clearInterval(keepAlive);
        subscriptionEvents.off('change', onRealtimeChange);
        if (!res.writableEnded) res.end();
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Unable to subscribe to mobile status events.',
      });
    }
  });

  // Real-time SSE stream for active session monitoring & immediate single-device termination push
  app.get('/api/auth/session-events', statusPollRateLimiter, (req, res) => {
    const token = extractEventStreamToken(req);
    const headerDeviceId = extractDeviceIdHeader(req);
    const initialAuth = subscriptionService.authenticateToken(token, headerDeviceId);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    if (!initialAuth.valid || !initialAuth.payload || !initialAuth.session) {
      res.write(
        `event: terminated\ndata: ${JSON.stringify({
          errorCode: initialAuth.errorCode || 'SESSION_TERMINATED',
          error: initialAuth.errorMessage || 'Your session has been terminated.',
          timestamp: new Date().toISOString(),
        })}\n\n`
      );
      res.end();
      return;
    }

    const boundEmail = initialAuth.payload.email;
    const boundSessionId = initialAuth.payload.sessionId;
    const boundMobile = initialAuth.session.mobileNumber || null;

    res.write(
      `event: connected\ndata: ${JSON.stringify({
        sessionId: boundSessionId,
        deviceId: initialAuth.session.deviceId,
        timestamp: new Date().toISOString(),
      })}\n\n`
    );

    let closed = false;
    const closeStream = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepAlive);
      subscriptionEvents.off('change', onRealtimeChange);
      if (!res.writableEnded) res.end();
    };

    const verifyAndTerminateIfInvalid = () => {
      if (closed || res.writableEnded) return;
      const latestAuth = subscriptionService.authenticateToken(token, headerDeviceId);
      if (!latestAuth.valid) {
        res.write(
          `event: terminated\ndata: ${JSON.stringify({
            errorCode: latestAuth.errorCode || 'SESSION_TERMINATED',
            error: latestAuth.errorMessage || 'Your session has been terminated.',
            timestamp: new Date().toISOString(),
          })}\n\n`
        );
        closeStream();
      }
    };

    const onRealtimeChange = (evt: SubscriptionRealtimeEvent) => {
      if (closed || res.writableEnded) return;
      const matchesUser =
        (evt.email && evt.email === boundEmail) ||
        (boundMobile && evt.mobileNumber && evt.mobileNumber === boundMobile) ||
        (evt.terminatedSessionId && evt.terminatedSessionId === boundSessionId);

      if (
        evt.type === 'SESSION_TERMINATED' ||
        evt.type === 'SUBSCRIBER_REMOVED' ||
        (matchesUser && (evt.type === 'APPROVAL_UPDATED' || evt.type === 'SUBSCRIPTION_UPDATED' || evt.type === 'SESSION_STARTED')) ||
        (evt.type === 'SESSION_STARTED' && evt.email === boundEmail && evt.newSessionId !== boundSessionId)
      ) {
        verifyAndTerminateIfInvalid();
        if (!closed && !res.writableEnded && matchesUser && boundMobile && (evt.type === 'APPROVAL_UPDATED' || evt.type === 'SUBSCRIPTION_UPDATED')) {
          try {
            const status = subscriptionService.checkMobileApprovalStatus({ mobileNumber: boundMobile });
            res.write(
              `event: status\ndata: ${JSON.stringify({
                reason: evt.type,
                ...status,
                timestamp: new Date().toISOString(),
              })}\n\n`
            );
          } catch {
            // Ignore transient status lookup errors
          }
        }
      }
    };

    subscriptionEvents.on('change', onRealtimeChange);
    const keepAlive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 20_000);

    req.on('close', closeStream);
  });

  // Strict Admin-controlled single-device subscriber login (registered Email or Mobile + mandatory Password)
  app.post('/api/auth/mobile-login', authRateLimiter, async (req, res) => {
    try {
      const {
        email,
        mobileNumber,
        identifier,
        password,
        fullName,
        inviteCode,
        deviceId,
        deviceLabel,
        preferredLanguage,
      } = req.body || {};

      // Reject empty password immediately before any lookup or sync (401 Unauthorized)
      if (typeof password !== 'string' || !password.trim()) {
        return res.status(401).json({
          success: false,
          errorCode: 'PASSWORD_REQUIRED',
          error: 'Please enter a valid password.',
        });
      }

      const resolvedDeviceId =
        typeof deviceId === 'string' && deviceId.trim()
          ? deviceId.trim()
          : extractDeviceIdHeader(req) || undefined;

      // On cold Cloud Run instances, sync the latest subscribers from Firestore before authenticating
      try {
        await subscriptionService.syncSubscribersFromFirestoreStrict('subscriber-login-sync');
      } catch (syncErr: any) {
        if (syncErr instanceof FirestorePersistenceError) {
          return res.status(syncErr.statusCode).json({
            success: false,
            errorCode: syncErr.errorCode,
            error: 'Unable to verify subscriber access with Firestore right now. Please retry.',
          });
        }
      }

      const result = await subscriptionService.loginSubscriberByMobile({
        email: typeof email === 'string' ? email : undefined,
        mobileNumber: typeof mobileNumber === 'string' ? mobileNumber : undefined,
        identifier: typeof identifier === 'string' ? identifier : undefined,
        password,
        fullName,
        inviteCode,
        deviceId: resolvedDeviceId,
        deviceLabel: typeof deviceLabel === 'string' ? deviceLabel : undefined,
        preferredLanguage: typeof preferredLanguage === 'string' ? preferredLanguage : undefined,
        ipAddress: req.ip,
      });
      if (result.session.role === 'ADMIN') {
        return res.status(403).json({
          success: false,
          errorCode: 'ADMIN_USE_DEDICATED_LOGIN',
          error: 'Please use the dedicated Admin Login page to access the Admin Console.',
        });
      }

      // Persist updated registered device ID & session metadata to Firestore `subscribers`
      await subscriptionService
        .persistSubscriberToFirestoreStrict(
          result.session.mobileNumber || result.session.email,
          result.session.email
        )
        .catch((err) =>
          console.warn('[Firestore] Failed to persist subscriber device ID on login:', err?.message || err)
        );

      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({
        success: true,
        ...result,
      });
    } catch (err: any) {
      const statusCode =
        err instanceof FirestorePersistenceError
          ? err.statusCode
          : typeof err?.statusCode === 'number'
          ? err.statusCode
          : 401;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || (statusCode === 401 ? 'INVALID_CREDENTIALS' : 'MOBILE_ACCESS_DENIED'),
        approvalStatus: err?.approvalStatus,
        isActive: err?.isActive,
        subscriptionStatus: err?.subscriptionStatus,
        mobileNumber: err?.mobileNumber,
        error: err?.message || 'Invalid credentials.',
      });
    }
  });

  // Obsolete OTP endpoints permanently disabled (410 Gone)
  app.post('/api/auth/request-otp', authRateLimiter, (_req, res) => {
    res.status(410).json({
      success: false,
      errorCode: 'OTP_DISABLED',
      error: 'OTP-based verification has been removed. Access is controlled by Admin approval.',
    });
  });

  app.post('/api/auth/verify-otp', authRateLimiter, (_req, res) => {
    res.status(410).json({
      success: false,
      errorCode: 'OTP_DISABLED',
      error: 'OTP-based verification has been removed. Access is controlled by Admin approval.',
    });
  });

  const UPSTREAM_ADMIN_LOGIN_URL =
    'https://nse-smart-intraday-scanner-575708052750.asia-south1.run.app/api/admin/login';

  const handleAdminLogin = async (req: Request, res: Response) => {
    try {
      const { email, passcode, password, deviceId, deviceLabel } = req.body || {};
      const cleanEmail = String(email || '').trim().toLowerCase();
      const credential = String(passcode ?? password ?? '');
      if (!cleanEmail || !credential.trim()) {
        return res.status(400).json({
          ok: false,
          success: false,
          isAdmin: false,
          error: 'Please enter your Administrator email and password.',
        });
      }

      const resolvedDeviceId =
        typeof deviceId === 'string' && deviceId.trim()
          ? deviceId.trim()
          : extractDeviceIdHeader(req) || undefined;
      const resolvedDeviceLabel =
        typeof deviceLabel === 'string' ? deviceLabel : undefined;

      let result: {
        token: string;
        session: ReturnType<typeof subscriptionService.buildSessionResponse>;
      } | null = null;
      let localErrMessage: string | null = null;

      try {
        result = subscriptionService.loginAdminWithPasscode(cleanEmail, credential, req.ip, {
          deviceId: resolvedDeviceId,
          deviceLabel: resolvedDeviceLabel,
        });
      } catch (localErr: any) {
        localErrMessage = localErr?.message || null;
      }

      // If local passcode didn't match, verify server-to-server against the allowlisted Cloud Run /api/admin/login endpoint
      if (!result) {
        let remoteErrorMessage: string | null = null;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 10_000);
          try {
            const upstreamRes = await fetch(UPSTREAM_ADMIN_LOGIN_URL, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
              },
              body: JSON.stringify({
                email: cleanEmail,
                username: cleanEmail,
                password: credential,
                passcode: credential,
              }),
              signal: controller.signal,
            });
            const upstreamText = await upstreamRes.text();
            let upstreamData: any = {};
            try {
              upstreamData = upstreamText ? JSON.parse(upstreamText) : {};
            } catch {
              upstreamData = {};
            }

            if (
              upstreamRes.ok &&
              (upstreamData?.ok === true ||
                upstreamData?.isAdmin === true ||
                upstreamData?.success === true)
            ) {
              const verifiedEmail =
                typeof upstreamData?.email === 'string' && upstreamData.email.trim()
                  ? upstreamData.email.trim().toLowerCase()
                  : cleanEmail;
              result = subscriptionService.issueVerifiedAdminSession(verifiedEmail, req.ip, {
                deviceId: resolvedDeviceId,
                deviceLabel: resolvedDeviceLabel,
                fullName:
                  typeof upstreamData?.fullName === 'string'
                    ? upstreamData.fullName
                    : typeof upstreamData?.name === 'string'
                    ? upstreamData.name
                    : undefined,
                authSource: 'CLOUD_RUN_ADMIN_LOGIN',
              });
            } else if (typeof upstreamData?.error === 'string' && upstreamData.error.trim()) {
              remoteErrorMessage = upstreamData.error.trim();
            }
          } finally {
            clearTimeout(timer);
          }
        } catch {
          // Upstream unreachable; fall through to standard auth failure
        }

        if (!result) {
          return res.status(401).json({
            ok: false,
            success: false,
            isAdmin: false,
            error: remoteErrorMessage || localErrMessage || 'Invalid Administrator email or password.',
          });
        }
      }

      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({
        ok: true,
        success: true,
        isAdmin: true,
        email: result.session.email,
        ...result,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 401).json({
        ok: false,
        success: false,
        isAdmin: false,
        error: err?.message || 'Admin login failed.',
      });
    }
  };

  app.post('/api/admin/login', authRateLimiter, handleAdminLogin);
  app.post('/api/auth/admin-login', authRateLimiter, handleAdminLogin);

  app.post('/api/auth/request-approval', authRateLimiter, (req, res) => {
    try {
      const { email, mobileNumber, identifier, fullName, inviteCode } = req.body || {};
      const record = subscriptionService.submitApprovalRequest(
        { email, mobileNumber, identifier, inviteCode },
        fullName,
        undefined,
        req.ip
      );
      res.status(201).json({
        success: true,
        record,
        message: UNAUTHORIZED_MOBILE_MSG,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'SELF_REGISTRATION_DISABLED',
        error: err?.message || UNAUTHORIZED_MOBILE_MSG,
      });
    }
  });

  // Subscriber Subscription Request Workflow Endpoints
  app.post('/api/subscriptions/request', authRateLimiter, (req, res) => {
    try {
      const {
        mobileNumber,
        identifier,
        fullName,
        email,
        notes,
        planCode,
        transactionRef,
        requestType,
      } = req.body || {};

      let allowEarlyRenewal = false;
      let resolvedMobile = mobileNumber;
      const token = extractBearerToken(req);
      if (token && (requestType === 'RENEWAL' || requestType === 'UPGRADE')) {
        const auth = subscriptionService.authenticateToken(token, extractDeviceIdHeader(req));
        if (auth.valid && auth.session && auth.session.mobileNumber) {
          const requestedNorm = mobileNumber ? normalizeMobileNumber(String(mobileNumber)) : auth.session.mobileNumber;
          if (requestedNorm === auth.session.mobileNumber) {
            allowEarlyRenewal = true;
            resolvedMobile = auth.session.mobileNumber;
          }
        }
      }

      const validPlanCode =
        planCode === 'MONTHLY' || planCode === 'QUARTERLY' ? planCode : undefined;

      const result = subscriptionService.submitSubscriptionRequest({
        mobileNumber: resolvedMobile,
        identifier,
        fullName,
        email,
        notes,
        planCode: validPlanCode,
        transactionRef: typeof transactionRef === 'string' ? transactionRef : undefined,
        allowEarlyRenewal,
        ipAddress: req.ip,
      });
      res.status(201).json({
        success: true,
        ...result,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'SUBSCRIPTION_REQUEST_FAILED',
        error: err?.message || 'Unable to submit subscription request.',
      });
    }
  });

  app.post('/api/subscriptions/acknowledge-approval', authRateLimiter, (req, res) => {
    try {
      const { mobileNumber, requestId } = req.body || {};
      const token = extractBearerToken(req);
      let verifiedEmail: string | undefined;
      if (token) {
        const auth = subscriptionService.authenticateToken(token, extractDeviceIdHeader(req));
        if (auth.valid && auth.session) {
          verifiedEmail = auth.session.email;
        }
      }
      const result = subscriptionService.acknowledgeApprovalPopup({
        mobileNumber: typeof mobileNumber === 'string' ? mobileNumber : undefined,
        requestId: typeof requestId === 'string' ? requestId : undefined,
        email: verifiedEmail,
        ipAddress: req.ip,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Unable to acknowledge approval notification.',
      });
    }
  });

  app.get('/api/auth/session', requireAuthenticatedUser, (req, res) => {
    const authSession = (req as any).authSession;
    const authPayload = (req as any).authPayload;
    const refreshedToken = authPayload
      ? subscriptionService.refreshSubscriberTokenToPlanExpiry(authPayload, authSession)
      : null;
    res.json({
      success: true,
      session: authSession,
      ...(refreshedToken ? { refreshedToken } : {}),
    });
  });

  app.post('/api/auth/logout', requireAuthenticatedUser, (req, res) => {
    const auth = (req as any).authSession;
    // IMPORTANT: Logging out only terminates the user's dashboard access session.
    // It NEVER stops, pauses, or disconnects the 24/7 backend autonomous trading engine or Angel One SmartAPI sessions.
    subscriptionService.logoutSession({
      email: auth.email,
      role: auth.role,
      ipAddress: req.ip,
    });
    console.log(
      `[SESSION_PERSIST][UI_LOGOUT_IGNORED] role=${auth.role} email=${auth.email} — UI session cleared ONLY; Angel One SmartAPI connection, broker tokens, and autoTradeEnabled remain ACTIVE.`
    );
    res.json({
      success: true,
      message:
        'Logged out successfully. Backend 24/7 Auto Trading and Angel One SmartAPI session remain ACTIVE independently.',
      autonomousTradingUnaffected: true,
      brokerSessionPreserved: true,
    });
  });

  // Share Market Trading Disclaimer Gate Endpoints (Requires authenticated session)
  app.get('/api/disclaimer/current', requireAuthenticatedUser, (req, res) => {
    const auth = (req as any).authSession;
    const disclaimer = subscriptionService.getActiveDisclaimerVersion();
    res.json({
      success: true,
      disclaimer,
      accepted: auth.role === 'ADMIN' ? true : Boolean(auth.disclaimerAccepted),
      acceptedVersion: auth.acceptedDisclaimerVersion || null,
      acceptedAt: auth.disclaimerAcceptedAt || null,
    });
  });

  app.post('/api/disclaimer/accept', requireAuthenticatedUser, (req, res) => {
    try {
      const auth = (req as any).authSession;
      const { version, agreed } = req.body || {};
      const result = subscriptionService.acceptDisclaimerVersion({
        email: auth.email,
        version: String(version || ''),
        agreed: Boolean(agreed),
        ipAddress: req.ip,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
      });
      res.json({
        success: true,
        ...result,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'DISCLAIMER_ACCEPT_FAILED',
        error: err?.message || 'Unable to save disclaimer acceptance.',
      });
    }
  });

  // Subscriber Display Language Preference Endpoint
  app.patch('/api/subscriber/language', requireAuthenticatedUser, (req, res) => {
    try {
      const auth = (req as any).authSession;
      const { language } = req.body || {};
      const result = subscriptionService.updateSubscriberLanguage({
        email: auth.email,
        language: String(language || ''),
        ipAddress: req.ip,
      });
      res.json({
        success: true,
        ...result,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Unable to update language preference.',
      });
    }
  });

  app.post('/api/subscriber/language', requireAuthenticatedUser, (req, res) => {
    try {
      const auth = (req as any).authSession;
      const { language } = req.body || {};
      const result = subscriptionService.updateSubscriberLanguage({
        email: auth.email,
        language: String(language || ''),
        ipAddress: req.ip,
      });
      res.json({
        success: true,
        ...result,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Unable to update language preference.',
      });
    }
  });

  // Protected Payment Endpoints (Approved Authenticated Users & Admin)
  app.post('/api/payments/create-order', paymentRateLimiter, requireAuthenticatedUser, async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { planCode } = req.body || {};
      const order = await subscriptionService.createPaymentOrder({
        email: session.email,
        planCode: planCode === 'QUARTERLY' ? 'QUARTERLY' : 'MONTHLY',
        ipAddress: req.ip,
      });
      res.status(201).json({ success: true, ...order });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to create payment order.',
      });
    }
  });

  app.post('/api/payments/verify', paymentRateLimiter, requireAuthenticatedUser, async (req, res) => {
    try {
      const session = (req as any).authSession;
      const {
        orderId,
        transactionId,
        razorpaySignature,
        checkoutProofSignature,
        simulateStatus,
        failureReason,
      } = req.body || {};

      const result = await subscriptionService.verifyAndActivatePayment({
        authenticatedEmail: session.email,
        orderId: String(orderId || ''),
        transactionId: String(transactionId || ''),
        razorpaySignature,
        checkoutProofSignature,
        simulateStatus,
        failureReason,
        ipAddress: req.ip,
      });
      res.json(result);
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Payment verification failed.',
      });
    }
  });

  // Protected Per-Subscriber Personal Broker API Endpoints (Approved & Active Subscription Users Only)
  app.get('/api/subscriber/broker-api', requireActiveSubscriptionOrAdmin, (req, res) => {
    const session = (req as any).authSession;
    res.json({
      success: true,
      config: subscriptionService.getSubscriberBrokerApi(session.email),
    });
  });

  app.post('/api/subscriber/broker-api', authRateLimiter, requireActiveSubscriptionOrAdmin, (req, res) => {
    try {
      const session = (req as any).authSession;
      const { brokerName, clientCode, apiKey, mpin, totpSecret, clearTotpSecret } = req.body || {};
      const config = subscriptionService.saveSubscriberBrokerApi({
        email: session.email,
        mobileNumber: session.mobileNumber,
        brokerName,
        clientCode,
        apiKey,
        mpin,
        totpSecret,
        clearTotpSecret: Boolean(clearTotpSecret),
        ipAddress: req.ip,
      });
      res.status(200).json({
        success: true,
        message: 'Your personal Broker API details have been encrypted and saved.',
        config,
        session: subscriptionService.buildSessionResponse(session.email, session.role),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to save Broker API details.',
      });
    }
  });

  app.post('/api/subscriber/broker-api/test', authRateLimiter, requireActiveSubscriptionOrAdmin, async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { oneTimeTotp, verifyGateway } = req.body || {};
      const result = await subscriptionService.testSubscriberBrokerApi({
        email: session.email,
        oneTimeTotp,
        verifyGateway: verifyGateway !== false,
        ipAddress: req.ip,
      });
      if (result.success && session.role !== 'ADMIN') {
        const subId = resolveAccountSubscriberId(session);
        foTradingEngine.updateStrategyConfig(
          { executionMode: tradingModeService.getFoExecutionMode() },
          session.email,
          subId
        );
        foTradingEngine
          .reconcileBrokerOrderBook(subId, {
            role: 'SUBSCRIBER',
            subscriberEmail: session.email,
          })
          .catch(() => {});
      }
      res.json({
        success: result.success,
        message: result.message,
        config: result.config,
        session: subscriptionService.buildSessionResponse(session.email, session.role),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to verify Broker API credentials.',
      });
    }
  });

  app.delete('/api/subscriber/broker-api', requireActiveSubscriptionOrAdmin, (req, res) => {
    try {
      const session = (req as any).authSession;
      const deleted = subscriptionService.deleteSubscriberBrokerApi(session.email, req.ip);
      res.json({
        success: true,
        deleted,
        config: null,
        message: deleted
          ? 'Your saved Broker API details have been removed.'
          : 'No saved Broker API details found.',
        session: subscriptionService.buildSessionResponse(session.email, session.role),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to remove Broker API details.',
      });
    }
  });

  // Protected Per-Subscriber Self-Service Static IP / Proxy Settings (Strictly scoped to logged-in subscriber's own Firestore doc)
  app.get('/api/subscriber/proxy', requireAuthenticatedUser, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      const session = (req as any).authSession;
      const proxyConfig = await getSubscriberProxyPublic(session.email);
      res.json({
        success: true,
        ...proxyConfig,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 500).json({
        success: false,
        errorCode: err?.errorCode || 'SUBSCRIBER_PROXY_ERROR',
        error: err?.message || 'Failed to load your Static IP / Proxy settings.',
      });
    }
  });

  app.post('/api/subscriber/proxy', authRateLimiter, requireAuthenticatedUser, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      const session = (req as any).authSession;
      const { proxy_host, proxy_port, proxy_user, proxy_pass, proxy_enabled } = req.body || {};
      const saved = await saveSubscriberProxy(session.email, {
        proxy_host,
        proxy_port,
        proxy_user,
        proxy_pass,
        proxy_enabled,
      });
      res.json({
        success: true,
        message: 'Your Static IP / Proxy settings have been saved.',
        ...saved,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'SUBSCRIBER_PROXY_ERROR',
        error: err?.message || 'Failed to save your Static IP / Proxy settings.',
      });
    }
  });

  app.post(
    '/api/subscriber/verify-proxy-ip',
    authRateLimiter,
    requireAuthenticatedUser,
    async (req, res) => {
      try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        const session = (req as any).authSession;
        const result = await verifySubscriberProxyIp(session.email);
        res.status(result.success ? 200 : 400).json(result);
      } catch (err: any) {
        res.status(err?.statusCode || 500).json({
          success: false,
          error: err?.message || 'Proxy IP verification failed.',
        });
      }
    }
  );

  const buildQuoteLtpMap = (state: any): Map<string, number> => {
    const map = new Map<string, number>(liveMarketFetcher.getAllStockLtpMap());
    const lists = [
      state?.step1Gainers,
      state?.step1Losers,
      state?.step3QualifiedList,
      state?.finalShortlist,
    ];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item?.symbol && typeof item.ltp === 'number') {
          map.set(item.symbol, item.ltp);
        }
      }
    }
    return map;
  };

  const lastAutoReconcileByUser = new Map<string, number>();

  const resolveAccountSubscriberId = (session: any): string => {
    if (session?.subscriberId && String(session.subscriberId).trim() && session.subscriberId !== 'admin') {
      return String(session.subscriberId).trim();
    }
    if (session?.role === 'ADMIN') {
      try {
        const db = getDb();
        const adminUser = db
          .prepare(
            `SELECT u.id
             FROM Admin_Users a
             JOIN Users u ON LOWER(u.email) = LOWER(a.email)
             WHERE a.is_active = 1
             LIMIT 1`
          )
          .get() as { id?: string } | undefined;
        if (adminUser?.id) return adminUser.id;
      } catch {
        // fallback below
      }
    }
    return String(session?.subscriberId || 'admin');
  };

  const mergePersistedAlgoOrders = (
    persisted: any[],
    inMemory: any[]
  ): any[] => {
    const out: any[] = [];
    const seenIds = new Set<string>();
    const seenBrokerIds = new Set<string>();
    for (const item of [...persisted, ...inMemory]) {
      if (!item || !item.id) continue;
      if (seenIds.has(item.id)) continue;
      const bId =
        typeof item.brokerOrderId === 'string' &&
        item.brokerOrderId.trim() &&
        !item.brokerOrderId.startsWith('PAPER-')
          ? item.brokerOrderId.trim()
          : '';
      if (bId && seenBrokerIds.has(bId)) continue;
      seenIds.add(item.id);
      if (bId) seenBrokerIds.add(bId);
      out.push(item);
    }
    return out;
  };

  const buildScopedAlgoState = (baseAlgo: any, session: any, quoteLtpMap?: Map<string, number>) => {
    if (!session || session.role === 'ADMIN') {
      const adminSubId = resolveAccountSubscriberId(session);
      const adminProj = tradeHistoryService.getSubscriberAlgoProjection(adminSubId, quoteLtpMap);
      const mergedOpen = mergePersistedAlgoOrders(
        adminProj.activePositions,
        baseAlgo?.activePositions || []
      );
      const mergedHistory = mergePersistedAlgoOrders(
        adminProj.tradeHistory,
        baseAlgo?.tradeHistory || []
      );
      const totalUnrealizedPnl = Number(
        mergedOpen.reduce((sum, p) => sum + Number(p.pnl || 0), 0).toFixed(2)
      );
      const totalRealizedPnl = Number(
        mergedHistory.reduce((sum, t) => sum + Number(t.pnl || 0), 0).toFixed(2)
      );
      return {
        ...baseAlgo,
        executionMode: tradingModeService.getFoExecutionMode(),
        activePositions: mergedOpen,
        tradeHistory: mergedHistory,
        totalUnrealizedPnl,
        totalRealizedPnl,
        usedMargin: Number(
          Math.max(Number(baseAlgo?.usedMargin || 0), adminProj.usedMargin).toFixed(2)
        ),
      };
    }
    const subProjection = tradeHistoryService.getSubscriberAlgoProjection(
      session.subscriberId,
      quoteLtpMap
    );
    const initialCap = Number(baseAlgo?.initialCapital || 250000);
    const availableCap = Math.max(
      0,
      Number((initialCap - subProjection.usedMargin + subProjection.totalRealizedPnl).toFixed(2))
    );
    const scopedLogs = [
      ...subProjection.activePositions.map((p) => ({
        id: `log-open-${p.id}`,
        timestamp: p.entryTime,
        symbol: p.symbol,
        action: 'ORDER_PLACED' as const,
        message: `${p.side} ${p.optionSymbol || p.symbol} @ ₹${p.entryPrice.toFixed(2)}`,
        details: `Qty ${p.quantity} · Target ₹${p.targetPrice.toFixed(2)} · SL ₹${p.stopLossPrice.toFixed(2)}`,
      })),
      ...subProjection.tradeHistory.slice(0, 20).map((t) => ({
        id: `log-closed-${t.id}`,
        timestamp: t.exitTime || t.entryTime,
        symbol: t.symbol,
        action: (t.status === 'TARGET_HIT'
          ? 'TARGET_REACHED'
          : t.status === 'SL_HIT'
          ? 'SL_TRIGGERED'
          : t.status === 'SQUARED_OFF'
          ? 'AUTO_SQUAREOFF'
          : 'MANUAL_EXIT') as any,
        message: `${t.status.replace(/_/g, ' ')}: ${t.optionSymbol || t.symbol}`,
        details: `Entry ₹${t.entryPrice.toFixed(2)} → Exit ₹${(t.exitPrice ?? t.currentPrice).toFixed(2)} · P&L ${t.pnl >= 0 ? '+' : ''}₹${t.pnl.toFixed(2)}`,
      })),
    ];

    const globalConfig = foTradingEngine.getStrategyConfig();
    const subConfig = foTradingEngine.getStrategyConfig(session.subscriberId);
    const subBrokerStatus = subscriptionService.getBrokerStatusForSubscriber(session.email);
    const effectiveSubAutoEnabled = Boolean(
      globalConfig.isAutoEnabled &&
        !globalConfig.emergencyStopActive &&
        subConfig.isAutoEnabled &&
        !subConfig.emergencyStopActive &&
        foTradingEngine.isSubscriberAutoTradingAllowedByAdmin(session.subscriberId, session.email)
    );

    return {
      ...baseAlgo,
      isEnabled: effectiveSubAutoEnabled,
      executionMode: tradingModeService.getFoExecutionMode(),
      availableCapital: availableCap,
      usedMargin: subProjection.usedMargin,
      totalRealizedPnl: subProjection.totalRealizedPnl,
      totalUnrealizedPnl: subProjection.totalUnrealizedPnl,
      brokerStatus: subBrokerStatus,
      activePositions: subProjection.activePositions,
      tradeHistory: subProjection.tradeHistory,
      decisionLogs: scopedLogs,
    };
  };

  const scopeScannerStateForSession = (state: any, session: any) => {
    if (!state?.algoEngine) return state;
    const quoteLtpMap = buildQuoteLtpMap(state);
    const globalTradingMode = tradingModeService.getMode();
    if (session?.role === 'ADMIN') {
      tradeHistoryService.syncAdminAlgoOrders(state.algoEngine.activePositions || [], true);
      tradeHistoryService.syncAdminAlgoOrders(state.algoEngine.tradeHistory || [], false);
      const adminSession = {
        ...session,
        subscriberId: resolveAccountSubscriberId(session),
      };
      const adminFoDashboard = foTradingEngine.getDashboardForSession(adminSession, state, quoteLtpMap);
      const mergedAdminAlgo = buildScopedAlgoState(state.algoEngine, adminSession, quoteLtpMap);
      return {
        ...state,
        globalTradingMode,
        algoEngine: {
          ...mergedAdminAlgo,
          foDashboard: adminFoDashboard,
          autoTradingDiagnostic: adminFoDashboard.autoTradingDiagnostic,
        },
      };
    }
    if (!session) return { ...state, globalTradingMode };
    const subFoDashboard = foTradingEngine.getDashboardForSession(session, state, quoteLtpMap);
    const scopedAlgo = buildScopedAlgoState(state.algoEngine, session, quoteLtpMap);

    const sanitizeSubscriberStock = (stock: any) => ({
      ...stock,
      volume: 0,
      turnoverCr: 0,
      oiChangePercent: 0,
      referenceCandle: {
        open: 0,
        high: 0,
        low: 0,
        close: 0,
        isCompleted: false,
      },
    });

    const sanitizeSubscriberAlert = (alert: any) => ({
      ...alert,
      referenceLevel: 0,
      oiChangePercent: 0,
    });

    const sanitizeSubscriberFoSignal = (sig: any) => ({
      ...sig,
      reason: 'Qualified F&O Setup',
      optionVolume: 0,
      openInterest: 0,
      bidAskSpreadPct: 0,
      liquidityScore: 0,
      selectionScore: 0,
      volume: 0,
    });

    const sanitizedFoDashboard = subFoDashboard
      ? {
          ...subFoDashboard,
          signals: Array.isArray(subFoDashboard.signals)
            ? subFoDashboard.signals.map(sanitizeSubscriberFoSignal)
            : [],
          top2HighVolumeSignals: Array.isArray(subFoDashboard.top2HighVolumeSignals)
            ? subFoDashboard.top2HighVolumeSignals.map(sanitizeSubscriberFoSignal)
            : [],
        }
      : subFoDashboard;

    return {
      ...state,
      globalTradingMode,
      marketSentiment: undefined,
      nifty50: state.nifty50
        ? {
            ...state.nifty50,
            candleStatus: 'PENDING',
            marketDirection: 'NEUTRAL',
            candle915To925: {
              open: 0,
              high: 0,
              low: 0,
              close: 0,
              isCompleted: false,
            },
          }
        : state.nifty50,
      step1Gainers: [],
      step1Losers: [],
      step2QualifiedGainers: [],
      step2QualifiedLosers: [],
      step3QualifiedList: [],
      top2Bullish: Array.isArray(state.top2Bullish)
        ? state.top2Bullish.map(sanitizeSubscriberStock)
        : [],
      top2Bearish: Array.isArray(state.top2Bearish)
        ? state.top2Bearish.map(sanitizeSubscriberStock)
        : [],
      finalShortlist: Array.isArray(state.finalShortlist)
        ? state.finalShortlist.map(sanitizeSubscriberStock)
        : [],
      activeAlerts: Array.isArray(state.activeAlerts)
        ? state.activeAlerts.map(sanitizeSubscriberAlert)
        : [],
      algoEngine: {
        ...scopedAlgo,
        decisionLogs: [],
        foDashboard: sanitizedFoDashboard,
        autoTradingDiagnostic: sanitizedFoDashboard?.autoTradingDiagnostic,
      },
    };
  };

  // Strictly Protected Scanner, Trade History, F&O & Algo Endpoints (Active Subscription or Admin Required)
  app.use(
    [
      '/api/market-data',
      '/api/refresh',
      '/api/mode',
      '/api/alert-mode',
      '/api/trigger-test-alert',
      '/api/reset-alerts',
      '/api/performance',
      '/api/trades',
      '/api/algo',
      '/api/fo',
      '/api/paper',
      '/api/sensex',
      '/api/high-volume-options',
      '/api/directional-momentum',
      '/api/precision-engine',
      '/api/nifty50-sector-options',
      '/api/integrated-opportunities',
      '/api/trading-mode',
      '/api/system-trading-config',
    ],
    requireActiveSubscriptionOrAdmin
  );

  // Read-only Global Trading Mode status directly from Firestore app_config
  app.get('/api/trading-mode', async (_req, res) => {
    try {
      const status = await tradingModeService.getStatusFromFirestoreStrict({ forceIpProbe: false });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        tradingMode: status.tradingMode,
        foExecutionMode: status.foExecutionMode,
        simpleExecutionMode: status.simpleExecutionMode,
        updatedAt: status.updatedAt,
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 500;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'FIRESTORE_READ_FAILED',
        error: err?.message || 'Failed to read global trading mode from Firestore.',
      });
    }
  });

  // Read-only persisted Master Trading Control Panel config directly from Firestore app_config
  app.get('/api/system-trading-config', async (_req, res) => {
    try {
      const { config } = await systemTradingConfigService.readLatestFromFirestoreStrict('cloud-sync');
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 500;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'FIRESTORE_READ_FAILED',
        error: err?.message || 'Failed to read system trading configuration from Firestore.',
      });
    }
  });

  // Main Market Data endpoint with ETag 304 conditional responses (0 bytes when unchanged on 3G/4G/5G)
  app.get('/api/market-data', async (req, res) => {
    try {
      const session = (req as any).authSession;
      await liveMarketFetcher.ensureWarmOrWait(1500);
      const state = marketEngine.refreshMarketData(false);
      const scoped = scopeScannerStateForSession(state, session);
      return sendJsonWithEtag(req, res, scoped);
    } catch (err: any) {
      console.error('Error fetching market data:', err);
      res.status(500).json({ error: 'Failed to process market data', message: err?.message });
    }
  });

  // Force Refresh (bounded wait so UI never hangs if external NSE/Yahoo endpoints stall)
  app.post('/api/refresh', async (req, res) => {
    try {
      const session = (req as any).authSession;
      await Promise.race([
        liveMarketFetcher.refreshLiveMarket(),
        new Promise<void>((resolve) => setTimeout(resolve, 5500)),
      ]);
      marketEngine.invalidateCache();
      const state = marketEngine.refreshMarketData(true);
      res.json(scopeScannerStateForSession(state, session));
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to force refresh', message: err?.message });
    }
  });

  // Switch Live vs Market Session Replay
  app.post('/api/mode', (req, res) => {
    const session = (req as any).authSession;
    const { mode, replayTimeMinutes } = req.body;
    if (mode === 'LIVE' || mode === 'REPLAY') {
      marketEngine.setMode(mode, replayTimeMinutes);
      const state = marketEngine.refreshMarketData(true);
      return res.json({ success: true, state: scopeScannerStateForSession(state, session) });
    }
    res.status(400).json({ error: 'Invalid mode. Must be LIVE or REPLAY.' });
  });

  // Alert Mode toggle (LTP Instant vs Candle Confirmed)
  app.post('/api/alert-mode', (req, res) => {
    const { mode } = req.body;
    if (mode === 'LTP_INSTANT' || mode === 'CANDLE_CONFIRMED') {
      marketEngine.setAlertMode(mode);
      return res.json({ success: true, mode });
    }
    res.status(400).json({ error: 'Invalid alert mode.' });
  });

  // Trigger Test Alert (for audio & vibration validation)
  app.post('/api/trigger-test-alert', (req, res) => {
    const { type } = req.body;
    const alertType = type === 'BUY_PUT' ? 'BUY PUT BREAKDOWN' : 'BUY CALL BREAKOUT';
    const alert = marketEngine.triggerManualTestAlert(alertType);
    res.json({ success: true, alert });
  });

  // Reset Alerts
  app.post('/api/reset-alerts', (req, res) => {
    marketEngine.resetAlerts();
    res.json({ success: true });
  });

  // Historical Performance Log (Strictly Subscriber-Isolated; pre-update history hidden from subscribers)
  app.get('/api/performance', (req, res) => {
    const session = (req as any).authSession;
    const records = tradeHistoryService.getSubscriberPerformanceRecords(
      session?.subscriberId,
      session?.role === 'ADMIN'
    );
    return sendJsonWithEtag(req, res, { records });
  });

  // Daily Performance Summary + Full Daily Trading Record Dashboard (Subscriber-Isolated / Admin View)
  app.get('/api/performance/dashboard', (req, res) => {
    try {
      const session = (req as any).authSession;
      const periodRaw = String(req.query.period || 'ALL').toUpperCase();
      const period =
        periodRaw === 'DAILY' || periodRaw === 'WEEKLY' || periodRaw === 'MONTHLY' || periodRaw === 'ALL'
          ? periodRaw
          : 'ALL';
      const date = typeof req.query.date === 'string' && req.query.date.trim() ? req.query.date.trim() : undefined;
      const dateFrom =
        typeof req.query.dateFrom === 'string' && req.query.dateFrom.trim()
          ? req.query.dateFrom.trim()
          : undefined;
      const dateTo =
        typeof req.query.dateTo === 'string' && req.query.dateTo.trim()
          ? req.query.dateTo.trim()
          : undefined;
      const requestedSubscriberId =
        typeof req.query.subscriberId === 'string' && req.query.subscriberId.trim()
          ? req.query.subscriberId.trim()
          : undefined;

      const data = tradeHistoryService.getPerformanceDashboardData({
        session,
        period,
        date,
        dateFrom,
        dateTo,
        subscriberId: session?.role === 'ADMIN' ? requestedSubscriberId : undefined,
        includeArchived: true,
      });

      const state = marketEngine.refreshMarketData(false);
      const apiHealth = foTradingEngine.getApiHealthStatus();
      const top2HighVolumeSignals = foTradingEngine.getTop2HighVolumeSignals(state);

      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({
        success: true,
        ...data,
        apiHealth,
        top2HighVolumeSignals,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'PERFORMANCE_DASHBOARD_ERROR',
        error: err?.message || 'Failed to load performance dashboard.',
      });
    }
  });

  // Subscriber / Admin Daily Performance CSV Export
  app.get('/api/performance/export', (req, res) => {
    try {
      const session = (req as any).authSession;
      const periodRaw = String(req.query.period || 'ALL').toUpperCase();
      const period =
        periodRaw === 'DAILY' || periodRaw === 'WEEKLY' || periodRaw === 'MONTHLY' || periodRaw === 'ALL'
          ? periodRaw
          : 'ALL';
      const date = typeof req.query.date === 'string' && req.query.date.trim() ? req.query.date.trim() : undefined;
      const dateFrom =
        typeof req.query.dateFrom === 'string' && req.query.dateFrom.trim()
          ? req.query.dateFrom.trim()
          : undefined;
      const dateTo =
        typeof req.query.dateTo === 'string' && req.query.dateTo.trim()
          ? req.query.dateTo.trim()
          : undefined;

      const data = tradeHistoryService.getPerformanceDashboardData({
        session,
        period,
        date,
        dateFrom,
        dateTo,
        includeArchived: true,
      });
      const csv = tradeHistoryService.exportDailyRecordsCsv(data.records, session?.role === 'ADMIN');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="profit-bull-daily-performance-${data.selectedDate || 'report'}.csv"`
      );
      res.send(csv);
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to export performance report.',
      });
    }
  });

  // Sync latest Angel One broker orders/fills into subscriber/admin Daily Performance Ledger
  app.post('/api/performance/sync-broker', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const brokerCtx =
        session?.role === 'ADMIN'
          ? { role: 'ADMIN' as const }
          : { role: 'SUBSCRIBER' as const, subscriberEmail: session?.email };
      const subscriberKey = resolveAccountSubscriberId(session);
      const reconciliation = await foTradingEngine.reconcileBrokerOrderBook(subscriberKey, brokerCtx);
      lastAutoReconcileByUser.set(subscriberKey, Date.now());
      const book = await angelBrokerService.getAngelBookSnapshot(brokerCtx);
      if (reconciliation.error) {
        return res.status(400).json({
          success: false,
          error: reconciliation.error,
          reconciliation,
          book,
        });
      }
      const message = `Synced ${reconciliation.syncedCount} order(s), imported ${reconciliation.importedCount} fill(s), and closed ${reconciliation.closedCount} position(s) from Angel One.`;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        message,
        reconciliation,
        book,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 500).json({
        success: false,
        error: err?.message || 'Unable to sync broker order history.',
      });
    }
  });

  // Sync latest Angel One broker orders/fills into subscriber/admin Daily Performance Ledger
  app.post('/api/performance/sync-broker', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const brokerCtx =
        session?.role === 'ADMIN'
          ? { role: 'ADMIN' as const }
          : { role: 'SUBSCRIBER' as const, subscriberEmail: session?.email };
      const subscriberKey = resolveAccountSubscriberId(session);
      const reconciliation = await foTradingEngine.reconcileBrokerOrderBook(subscriberKey, brokerCtx);
      lastAutoReconcileByUser.set(subscriberKey, Date.now());
      const book = await angelBrokerService.getAngelBookSnapshot(brokerCtx);
      if (reconciliation.error) {
        return res.status(400).json({
          success: false,
          error: reconciliation.error,
          reconciliation,
          book,
        });
      }
      const message = `Synced ${reconciliation.syncedCount} order(s), imported ${reconciliation.importedCount} fill(s), and closed ${reconciliation.closedCount} position(s) from Angel One.`;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        message,
        reconciliation,
        book,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 500).json({
        success: false,
        error: err?.message || 'Unable to sync broker order history.',
      });
    }
  });

  // Private Subscriber Trading History Endpoints
  app.get('/api/trades/export', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const result = await tradeHistoryService.getSubscriberTradesAsync({
        session,
        requestedSubscriberId:
          typeof req.query.subscriberId === 'string' ? req.query.subscriberId : undefined,
        symbol: typeof req.query.symbol === 'string' ? req.query.symbol : undefined,
        tradeType: typeof req.query.tradeType === 'string' ? req.query.tradeType : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        pnlFilter: typeof req.query.pnlFilter === 'string' ? req.query.pnlFilter : undefined,
      });
      const csv = tradeHistoryService.exportTradesCsv(
        result.trades,
        session?.role === 'ADMIN'
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="trading-history-${session?.subscriberId || 'account'}.csv"`
      );
      res.send(csv);
    } catch (err: any) {
      res.status(err?.statusCode || 403).json({
        success: false,
        errorCode: err?.errorCode || 'TRADE_ACCESS_DENIED',
        error: err?.message || 'Access denied.',
      });
    }
  });

  app.get('/api/trades', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const result = await tradeHistoryService.getSubscriberTradesAsync({
        session,
        requestedSubscriberId:
          typeof req.query.subscriberId === 'string' ? req.query.subscriberId : undefined,
        symbol: typeof req.query.symbol === 'string' ? req.query.symbol : undefined,
        tradeType: typeof req.query.tradeType === 'string' ? req.query.tradeType : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        pnlFilter: typeof req.query.pnlFilter === 'string' ? req.query.pnlFilter : undefined,
      });
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({
        success: true,
        subscriberId: session?.subscriberId || null,
        ...result,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 403).json({
        success: false,
        errorCode: err?.errorCode || 'TRADE_ACCESS_DENIED',
        error: err?.message || 'Access denied.',
      });
    }
  });

  app.get('/api/trades/:id', (req, res) => {
    try {
      const session = (req as any).authSession;
      const trade = tradeHistoryService.getTradeByIdForSession(req.params.id, session);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({ success: true, trade });
    } catch (err: any) {
      res.status(err?.statusCode || 403).json({
        success: false,
        errorCode: err?.errorCode || 'TRADE_ACCESS_DENIED',
        error: err?.message || 'Access denied.',
      });
    }
  });

  app.post(['/api/trades', '/api/algo/place-trade'], (req, res) => {
    try {
      const session = (req as any).authSession;
      const body = req.body || {};

      if (
        session?.role !== 'ADMIN' &&
        body.subscriberId &&
        String(body.subscriberId) !== session.subscriberId
      ) {
        return res.status(403).json({
          success: false,
          errorCode: 'TRADE_ACCESS_DENIED',
          error: 'Access denied: Subscribers cannot record trades under another subscriber ID.',
        });
      }

      const targetSubscriberId =
        session?.role === 'ADMIN' && body.subscriberId
          ? String(body.subscriberId)
          : session.subscriberId;

      const trade = tradeHistoryService.recordTrade({
        subscriberId: targetSubscriberId,
        subscriberEmail: session?.role === 'ADMIN' && body.subscriberId ? undefined : session.email,
        subscriberName: session?.role === 'ADMIN' && body.subscriberId ? undefined : session.fullName,
        subscriberMobile: session?.role === 'ADMIN' && body.subscriberId ? undefined : session.mobileNumber,
        symbol: body.symbol,
        stockName: body.stockName || body.name || body.symbol,
        optionSymbol: body.optionSymbol,
        tradeType: body.tradeType || body.side || 'BUY',
        quantity: Number(body.quantity || 1),
        entryPrice: Number(body.entryPrice),
        exitPrice: body.exitPrice !== undefined && body.exitPrice !== null ? Number(body.exitPrice) : undefined,
        tradeDate: body.tradeDate,
        tradeTime: body.tradeTime,
        tradeStatus: body.tradeStatus || body.status,
        executionMode: body.executionMode || algoEngine.getState().executionMode,
        brokerOrderId: body.brokerOrderId,
        instrumentType: body.instrumentType,
        optionType: body.optionType,
        metadata: body.metadata || {
          targetPrice: body.targetPrice,
          stopLossPrice: body.stopLossPrice,
        },
      });

      subscriptionService.logAudit({
        actorEmail: session.email,
        actorRole: session.role,
        action: 'SUBSCRIBER_TRADE_RECORDED',
        targetEmail: trade.subscriberEmail || session.email,
        entityType: 'Subscriber_Trade_History',
        entityId: trade.id,
        details: {
          subscriberId: trade.subscriberId,
          symbol: trade.symbol,
          tradeType: trade.tradeType,
          quantity: trade.quantity,
          entryPrice: trade.entryPrice,
          exitPrice: trade.exitPrice,
          pnl: trade.pnl,
          tradeStatus: trade.tradeStatus,
        },
        ipAddress: req.ip,
      });

      const currentState = marketEngine.refreshMarketData(false);
      res.status(201).json({
        success: true,
        trade,
        state: buildScopedAlgoState(
          algoEngine.getState(),
          session,
          buildQuoteLtpMap(currentState)
        ),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to record trade.',
      });
    }
  });

  // Algo Trading Control Endpoints (Strictly Admin-Controlled)
  app.post('/api/algo/toggle', async (req, res) => {
    try {
      const session = (req as any).authSession;
      if (!session || session.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          errorCode: 'AUTO_TRADING_ADMIN_ONLY',
          error: 'Auto-trading is managed by Admin only.',
        });
      }
      const enabled = Boolean(req.body?.enabled);
      const ipConn = angelBrokerService.getConnectivityStatus();
      algoEngine.setAlgoEnabled(enabled);
      foTradingEngine.updateStrategyConfig({ isAutoEnabled: enabled }, session.email);
      await systemTradingConfigService
        .saveAndApplyAllPersistent({ auto_trading_enabled: enabled }, session.email)
        .catch(() => {});
      subscriptionService
        .syncAllSubscriberExecutionStatesToFirestore({
          globalAutoTradingEnabled: enabled,
          executionMode: tradingModeService.getMode(),
          actorEmail: session.email,
        })
        .catch(() => {});
      return res.json({
        success: true,
        isEnabled: enabled,
        warning:
          enabled && ipConn.liveOrdersBlocked && algoEngine.getState().executionMode === 'BROKER_LIVE'
            ? `Auto-Trading armed, but live orders are held until Static IP verification passes (Actual: ${ipConn.actualOutgoingIp || 'checking'} vs Registered: ${ipConn.registeredStaticIp}).`
            : undefined,
        state: algoEngine.getState(),
      });
    } catch (err: any) {
      return res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to toggle Auto-Trading.',
      });
    }
  });

  app.post('/api/algo/mode', (_req, res) => {
    return res.status(403).json({
      success: false,
      errorCode: 'TRADING_MODE_CENTRALIZED_IN_SETTINGS',
      error: 'Trading Mode is centralized and can only be changed by an Administrator from Settings.',
    });
  });

  app.post('/api/algo/settings', (req, res) => {
    const session = (req as any).authSession;
    const { maxOpenPositions, capitalPerTrade, targetPct, stopLossPct, trailingStopLossEnabled } = req.body;
    algoEngine.updateRiskSettings({
      maxOpenPositions: typeof maxOpenPositions === 'number' ? maxOpenPositions : undefined,
      capitalPerTrade: typeof capitalPerTrade === 'number' ? capitalPerTrade : undefined,
      targetPct: typeof targetPct === 'number' ? targetPct : undefined,
      stopLossPct: typeof stopLossPct === 'number' ? stopLossPct : undefined,
      trailingStopLossEnabled: typeof trailingStopLossEnabled === 'boolean' ? trailingStopLossEnabled : undefined,
    });
    res.json({
      success: true,
      state: buildScopedAlgoState(algoEngine.getState(), session),
    });
  });

  app.post('/api/algo/trailing-sl', (req, res) => {
    const session = (req as any).authSession;
    const { enabled } = req.body;
    algoEngine.setTrailingStopLoss(Boolean(enabled));
    res.json({
      success: true,
      state: buildScopedAlgoState(algoEngine.getState(), session),
    });
  });

  app.post('/api/algo/close-position', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { positionId, exitPrice } = req.body || {};
      const timeStr = marketEngine.formatISTTime(marketEngine.getISTDate());
      const currentState = marketEngine.refreshMarketData(false);
      const quoteMap = buildQuoteLtpMap(currentState);

      const dbTrade = tradeHistoryService.getTradeById(String(positionId || ''));
      if (dbTrade) {
        const resolvedExit =
          typeof exitPrice === 'number' && exitPrice > 0
            ? exitPrice
            : quoteMap.get(dbTrade.symbol) ?? dbTrade.entryPrice;

        if (dbTrade.instrumentType === 'ATM_OPTION') {
          const foClose = await foTradingEngine.closeFOTrade({
            tradeId: dbTrade.id,
            session,
            exitPrice: typeof exitPrice === 'number' && exitPrice > 0 ? exitPrice : undefined,
            status: 'MANUAL_EXIT',
          });
          return res.json({
            success: true,
            trade: foClose.trade,
            foSession: foClose.session,
            state: buildScopedAlgoState(algoEngine.getState(), session, quoteMap),
          });
        }

        const closedTrade = tradeHistoryService.closeTrade({
          tradeId: dbTrade.id,
          session,
          exitPrice: resolvedExit,
          exitTime: timeStr,
          status: 'MANUAL_EXIT',
        });
        return res.json({
          success: true,
          trade: closedTrade,
          state: buildScopedAlgoState(algoEngine.getState(), session, quoteMap),
        });
      }

      if (session?.role === 'ADMIN') {
        const ok = await algoEngine.manualClosePosition(positionId, timeStr);
        if (ok) {
          tradeHistoryService.syncAdminAlgoOrders(algoEngine.getState().tradeHistory || [], false);
        }
        return res.json({ success: ok, state: algoEngine.getState() });
      }

      return res.status(404).json({
        success: false,
        errorCode: 'TRADE_NOT_FOUND',
        error: 'Open position not found for your account.',
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'TRADE_ACCESS_DENIED',
        error: err?.message || 'Unable to close position.',
      });
    }
  });

  app.post('/api/algo/square-off-all', async (req, res) => {
    const session = (req as any).authSession;
    const timeStr = marketEngine.formatISTTime(marketEngine.getISTDate());
    const currentState = marketEngine.refreshMarketData(false);
    const quoteMap = buildQuoteLtpMap(currentState);

    let count = tradeHistoryService.squareOffAllForSubscriber(
      session?.subscriberId || '',
      timeStr,
      quoteMap
    );
    if (session?.role === 'ADMIN') {
      const engineCount = await algoEngine.squareOffAll(timeStr);
      tradeHistoryService.syncAdminAlgoOrders(algoEngine.getState().tradeHistory || [], false);
      count = Math.max(count, engineCount);
    }

    res.json({
      success: true,
      squaredOffCount: count,
      state: buildScopedAlgoState(algoEngine.getState(), session, quoteMap),
    });
  });

  // Read-Only Auto Trading Execution Diagnostic (NEVER places any order)
  app.get('/api/algo/auto-trading-diagnostic', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const state = marketEngine.refreshMarketData(false);
      const refreshBooks = req.query.refreshBooks !== '0';
      const brokerCtx =
        session?.role === 'ADMIN'
          ? { role: 'ADMIN' as const }
          : { role: 'SUBSCRIBER' as const, subscriberEmail: session?.email };
      const subId = resolveAccountSubscriberId(session);
      const diagnostic = await foTradingEngine.getAutoTradingDiagnostic(
        state,
        subId,
        refreshBooks,
        brokerCtx
      );
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({
        success: true,
        diagnostic,
        brokerStatus:
          session?.role === 'ADMIN'
            ? angelBrokerService.getStatus()
            : subscriptionService.getBrokerStatusForSubscriber(session.email),
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to compute auto-trading diagnostic.',
      });
    }
  });

  app.post(['/api/algo/reset', '/api/algo/new-session'], (req, res) => {
    const session = (req as any).authSession;
    if (session?.role === 'ADMIN') {
      algoEngine.resetAccount();
      marketEngine.resetAlerts();
      return res.json({
        success: true,
        message: 'Live scanner session refreshed. Permanent trade database records remain intact.',
        state: algoEngine.getState(),
        brokerStatus: angelBrokerService.getStatus(),
      });
    }

    // For subscribers: only square off open positions cleanly; never delete DB records or alter other users
    const timeStr = marketEngine.formatISTTime(marketEngine.getISTDate());
    tradeHistoryService.squareOffAllForSubscriber(session?.subscriberId || '', timeStr);
    const scopedState = buildScopedAlgoState(algoEngine.getState(), session);
    res.json({
      success: true,
      message: 'New session started for your subscriber account.',
      state: scopedState,
      brokerStatus: scopedState.brokerStatus,
    });
  });

  // Angel One SmartAPI Integration Endpoints (Scoped per role)
  app.get('/api/algo/angel/status', (req, res) => {
    const session = (req as any).authSession;
    if (session?.role !== 'ADMIN') {
      return res.json(subscriptionService.getBrokerStatusForSubscriber(session.email));
    }
    res.json(angelBrokerService.getStatus());
  });

  app.get('/api/algo/angel/egress-ip', async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      if (forceRefresh || !angelBrokerService.getOutboundIpInfo().actualOutgoingIp) {
        await angelBrokerService.verifyStaticOutboundIp(forceRefresh);
        foTradingEngine.syncStaticIpMismatchAlert();
      }
      const info = angelBrokerService.getOutboundIpInfo();
      const connectivity = angelBrokerService.getConnectivityStatus();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        ...info,
        connectivity,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Unable to verify outbound Static IP.',
      });
    }
  });

  app.post('/api/algo/angel/connect', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { apiKey, clientCode, mpin, totp, totpSecret } = req.body;

      if (session?.role !== 'ADMIN') {
        subscriptionService.saveSubscriberBrokerApi({
          email: session.email,
          mobileNumber: session.mobileNumber,
          brokerName: 'Angel One SmartAPI',
          clientCode,
          apiKey,
          mpin,
          totpSecret,
          ipAddress: req.ip,
        });
        const testRes = await subscriptionService.testSubscriberBrokerApi({
          email: session.email,
          oneTimeTotp: totp,
          verifyGateway: true,
          ipAddress: req.ip,
        });
        if (testRes.success) {
          const subId = resolveAccountSubscriberId(session);
          // Never auto-enable subscriber auto-trading on broker connect; Admin controls auto-trading exclusively.
          foTradingEngine
            .reconcileBrokerOrderBook(subId, {
              role: 'SUBSCRIBER',
              subscriberEmail: session.email,
            })
            .catch(() => {});
        }
        const scopedState = buildScopedAlgoState(algoEngine.getState(), session);
        return res.status(testRes.success ? 200 : 400).json({
          success: testRes.success,
          message: testRes.message,
          error: testRes.success ? undefined : testRes.message,
          brokerStatus: scopedState.brokerStatus,
          algoState: scopedState,
        });
      }

      const result = await angelBrokerService.connect({
        apiKey,
        clientCode,
        mpin,
        totp,
        totpSecret,
      });
      if (result.success) {
        algoEngine.syncRealBrokerMargin();
        const adminSubId = resolveAccountSubscriberId(session);
        foTradingEngine.reconcileBrokerOrderBook(adminSubId, { role: 'ADMIN' }).catch(() => {});

        // Persist encrypted Admin broker credentials & status in server-only Firestore app_config/admin_console_state
        const brokerStatusSnapshot = angelBrokerService.getStatus();
        const connSnapshot = angelBrokerService.getConnectivityStatus();
        const nowIso = new Date().toISOString();
        await mergeAdminConsoleStateInFirestore(
          {
            brokerVault: {
              clientId: String(clientCode || '').trim().toUpperCase().slice(0, 40),
              apiKeyEnc:
                typeof apiKey === 'string' && apiKey.trim()
                  ? encryptSensitivePayload(apiKey.trim())
                  : null,
              mpinEnc:
                typeof mpin === 'string' && mpin.trim()
                  ? encryptSensitivePayload(mpin.trim())
                  : null,
              totpSecretEnc:
                typeof totpSecret === 'string' && totpSecret.trim()
                  ? encryptSensitivePayload(totpSecret.trim().toUpperCase().replace(/[\s-]/g, ''))
                  : null,
              verifiedStaticIpv4: String(
                connSnapshot.reservedStaticIp || connSnapshot.registeredStaticIp || ''
              ).trim(),
              staticIpVerified: connSnapshot.staticIpVerificationStatus === 'VERIFIED',
              verifiedAt:
                connSnapshot.lastSuccessfulIpVerificationAt ||
                connSnapshot.lastIpVerificationAt ||
                null,
              isConnected: Boolean(brokerStatusSnapshot.isConnected),
              accountName: brokerStatusSnapshot.accountName || null,
              lastConnectedAt: nowIso,
              updatedBy: session.email,
              updatedAt: nowIso,
            },
          },
          session.email
        );

        const adminTokens = angelBrokerService.getAdminSessionTokensForPersistence();
        const masterAutoFlag = Boolean(
          systemTradingConfigService.getConfig().auto_trading_enabled
        );
        await savePersistentBrokerSession({
          accountKey: ADMIN_PERSISTENT_SESSION_ID,
          role: 'ADMIN',
          email: session.email,
          clientCode: String(clientCode || adminTokens.clientCode || '').trim().toUpperCase(),
          apiKey: typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : adminTokens.apiKey,
          mpin: typeof mpin === 'string' && mpin.trim() ? mpin.trim() : adminTokens.mpin,
          totpSecret:
            typeof totpSecret === 'string' && totpSecret.trim()
              ? totpSecret.trim().toUpperCase().replace(/[\s-]/g, '')
              : adminTokens.totpSecret,
          jwtToken: adminTokens.jwtToken,
          refreshToken: adminTokens.refreshToken,
          feedToken: adminTokens.feedToken,
          keepAliveOnLogout: true,
          autoTradeEnabled: masterAutoFlag,
          isConnected: Boolean(brokerStatusSnapshot.isConnected),
          accountName: brokerStatusSnapshot.accountName || null,
          lastLoginAt: nowIso,
          lastRefreshAt: nowIso,
          lastVerifiedAt: nowIso,
          lastError: null,
        });

        // Keep SQLite system_config in sync with the verified credentials & tokens so
        // watchdog/boot auto-relogin never replays an older invalid MPIN (AB1007).
        angelAutoSessionManager.syncVerifiedAdminSession({
          clientId: String(clientCode || adminTokens.clientCode || '').trim().toUpperCase(),
          apiKey: typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : adminTokens.apiKey,
          mpin: typeof mpin === 'string' && mpin.trim() ? mpin.trim() : adminTokens.mpin,
          totpSecret:
            typeof totpSecret === 'string' && totpSecret.trim()
              ? totpSecret.trim().toUpperCase().replace(/[\s-]/g, '')
              : adminTokens.totpSecret,
          jwtToken: adminTokens.jwtToken,
          refreshToken: adminTokens.refreshToken,
          feedToken: adminTokens.feedToken,
          actor: session.email || 'admin-connect',
        });
      }
      res.status(result.success ? 200 : 400).json({
        ...result,
        error: result.success ? undefined : result.message,
        brokerStatus: angelBrokerService.getStatus(),
        algoState: buildScopedAlgoState(algoEngine.getState(), session),
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to connect Angel One SmartAPI',
      });
    }
  });

  app.post(['/api/algo/angel/disconnect', '/api/algo/angel/clear-credentials'], async (req, res) => {
    try {
      const session = (req as any).authSession;
      if (session?.role !== 'ADMIN') {
        subscriptionService.deleteSubscriberBrokerApi(session.email, req.ip);
        const scopedState = buildScopedAlgoState(algoEngine.getState(), session);
        return res.json({
          success: true,
          message: 'Your personal Angel One SmartAPI credentials have been removed.',
          brokerStatus: scopedState.brokerStatus,
          algoState: scopedState,
        });
      }

      angelBrokerService.clearCredentials();
      await disablePersistentBrokerSession(
        ADMIN_PERSISTENT_SESSION_ID,
        'ADMIN_MANUAL_DISCONNECT'
      );
      algoEngine.setUseRealMoney(false);
      tradingModeService.forceSafePaperFallback(
        session.email,
        'Angel One SmartAPI credentials cleared by Administrator'
      );

      const connSnapshot = angelBrokerService.getConnectivityStatus();
      const nowIso = new Date().toISOString();
      await mergeAdminConsoleStateInFirestore(
        {
          brokerVault: {
            clientId: '',
            apiKeyEnc: null,
            mpinEnc: null,
            totpSecretEnc: null,
            verifiedStaticIpv4: String(
              connSnapshot.reservedStaticIp || connSnapshot.registeredStaticIp || ''
            ).trim(),
            staticIpVerified: connSnapshot.staticIpVerificationStatus === 'VERIFIED',
            verifiedAt:
              connSnapshot.lastSuccessfulIpVerificationAt ||
              connSnapshot.lastIpVerificationAt ||
              null,
            isConnected: false,
            accountName: 'Angel One (Not Connected)',
            lastConnectedAt: null,
            updatedBy: session.email,
            updatedAt: nowIso,
          },
        },
        session.email
      );

      algoEngine.addSessionLog(
        'SYSTEM',
        'EVALUATING',
        'ANGEL ONE CREDENTIALS CLEARED: Disconnected from broker.',
        'API key and login credentials wiped. Global Trading Mode returned safely to PAPER TRADING.'
      );
      res.json({
        success: true,
        message: 'Angel One SmartAPI credentials cleared. Account disconnected.',
        brokerStatus: angelBrokerService.getStatus(),
        algoState: algoEngine.getState(),
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 500;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to clear Angel One credentials in Firestore.',
      });
    }
  });

  app.post('/api/algo/angel/set-key', (req, res) => {
    const session = (req as any).authSession;
    if (session?.role !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Subscribers manage their personal API credentials from My Plan.',
      });
    }
    const { apiKey } = req.body;
    if (apiKey && typeof apiKey === 'string') {
      angelBrokerService.setApiKey(apiKey);
      return res.json({
        success: true,
        brokerStatus: angelBrokerService.getStatus(),
      });
    }
    res.status(400).json({ error: 'Valid API Key required.' });
  });

  app.post('/api/algo/angel/sync-funds', async (req, res) => {
    const session = (req as any).authSession;
    if (session?.role !== 'ADMIN') {
      try {
        const subCtx = { role: 'SUBSCRIBER' as const, subscriberEmail: session.email };
        const funds = await angelBrokerService.fetchRMSBalance(subCtx);
        const scopedState = buildScopedAlgoState(algoEngine.getState(), session);
        return res.json({
          success: true,
          funds,
          brokerStatus: scopedState.brokerStatus,
          algoState: scopedState,
        });
      } catch (e: any) {
        return res.status(500).json({
          success: false,
          error: e?.message || 'Failed to sync your Angel One RMS balance.',
        });
      }
    }
    try {
      const funds = await angelBrokerService.fetchRMSBalance({ role: 'ADMIN' });
      algoEngine.syncRealBrokerMargin();
      res.json({
        success: true,
        funds,
        brokerStatus: angelBrokerService.getStatus(),
        algoState: algoEngine.getState(),
      });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e?.message || 'Failed to sync RMS balance' });
    }
  });

  // Live Angel Book — Order Book, Trade Book, Positions & Funds (strictly role/account isolated)
  app.get(['/api/algo/angel/book', '/api/algo/angel/order-book'], async (req, res) => {
    try {
      const session = (req as any).authSession;
      const brokerCtx =
        session?.role === 'ADMIN'
          ? { role: 'ADMIN' as const }
          : { role: 'SUBSCRIBER' as const, subscriberEmail: session?.email };
      const book = await angelBrokerService.getAngelBookSnapshot(brokerCtx);
      // Throttled automatic Order Book & API trade history sync (once every 20s per user while connected)
      if (book.connected && book.isRealSessionAuthenticated) {
        const subId = resolveAccountSubscriberId(session);
        const lastSyncMs = lastAutoReconcileByUser.get(subId) || 0;
        if (Date.now() - lastSyncMs >= 20_000) {
          lastAutoReconcileByUser.set(subId, Date.now());
          foTradingEngine.reconcileBrokerOrderBook(subId, brokerCtx).catch(() => {});
        }
      }
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({
        success: true,
        book,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to fetch Angel One Order Book.',
      });
    }
  });

  app.post('/api/algo/angel/cancel-order', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const orderId = String(req.body?.orderId || '').trim();
      const varietyRaw = String(req.body?.variety || 'NORMAL').trim().toUpperCase();
      const allowedVarieties = new Set(['NORMAL', 'STOPLOSS', 'AMO', 'ROBO']);
      const variety = allowedVarieties.has(varietyRaw) ? varietyRaw : 'NORMAL';

      if (!orderId || orderId.length > 64) {
        return res.status(400).json({
          success: false,
          error: 'A valid Angel One Order ID is required.',
        });
      }

      const brokerCtx =
        session?.role === 'ADMIN'
          ? { role: 'ADMIN' as const }
          : { role: 'SUBSCRIBER' as const, subscriberEmail: session?.email };

      const cancelResult = await angelBrokerService.cancelOrderLive(orderId, variety, brokerCtx);
      const subId = resolveAccountSubscriberId(session);
      await foTradingEngine.reconcileBrokerOrderBook(subId, brokerCtx).catch(() => {});
      const book = await angelBrokerService.getAngelBookSnapshot(brokerCtx);
      res.status(cancelResult.success ? 200 : 400).json({
        success: cancelResult.success,
        message: cancelResult.message,
        error: cancelResult.success ? undefined : cancelResult.message,
        orderId,
        book,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to cancel Angel One order.',
      });
    }
  });

  app.post('/api/algo/angel/reconcile-orders', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const brokerCtx =
        session?.role === 'ADMIN'
          ? { role: 'ADMIN' as const }
          : { role: 'SUBSCRIBER' as const, subscriberEmail: session?.email };
      const subscriberKey = resolveAccountSubscriberId(session);
      const reconciliation = await foTradingEngine.reconcileBrokerOrderBook(subscriberKey, brokerCtx);
      lastAutoReconcileByUser.set(subscriberKey, Date.now());
      const book = await angelBrokerService.getAngelBookSnapshot(brokerCtx);
      const summaryMessage = reconciliation.error
        ? reconciliation.error
        : `Synchronized ${reconciliation.syncedCount} existing order(s), imported ${reconciliation.importedCount} API fill(s), and closed ${reconciliation.closedCount} position(s) from Angel One Order Book.`;
      res.json({
        success: !reconciliation.error,
        error: reconciliation.error || undefined,
        reconciliation: {
          ...reconciliation,
          updatedTrades: reconciliation.syncedCount + reconciliation.importedCount,
          message: summaryMessage,
        },
        book,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to reconcile Angel One Order Book.',
      });
    }
  });

  app.post('/api/algo/angel/update-funds', (req, res) => {
    const session = (req as any).authSession;
    if (session?.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Administrator privileges required.' });
    }
    const { net, cash } = req.body;
    if (typeof net === 'number' && net >= 0) {
      angelBrokerService.setCustomMargin(net, typeof cash === 'number' ? cash : undefined);
      algoEngine.syncRealBrokerMargin();
      return res.json({
        success: true,
        brokerStatus: angelBrokerService.getStatus(),
        algoState: algoEngine.getState(),
      });
    }
    res.status(400).json({ error: 'Valid net balance required.' });
  });

  app.post('/api/algo/real-money', (req, res) => {
    const session = (req as any).authSession;
    const body = req.body || {};
    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : Boolean(body.useRealMoney);
    const rawPct = body.allocPct !== undefined ? body.allocPct : body.allocatedPct;
    const allocPct = typeof rawPct === 'number' && Number.isFinite(rawPct) ? rawPct : undefined;
    algoEngine.setUseRealMoney(enabled, allocPct);
    res.json({
      success: true,
      algoState: buildScopedAlgoState(algoEngine.getState(), session),
    });
  });

  app.post('/api/algo/angel/routing-contract', (req, res) => {
    const session = (req as any).authSession;
    const {
      reset,
      variety,
      exchange,
      producttype,
      ordertype,
      duration,
      targetPct,
      stopLossPct,
      trailingStopLossEnabled,
    } = req.body || {};

    if (reset) {
      const routingContract = angelBrokerService.resetRoutingContract();
      algoEngine.updateRiskSettings({ targetPct: 1.5, stopLossPct: 0.8 });
      algoEngine.addSessionLog(
        'ANGEL_ONE',
        'EVALUATING',
        'SMARTAPI ROUTING CONTRACT RESET TO DEFAULTS.',
        `Variety: ${routingContract.variety}, Exchange: ${routingContract.exchange}, Product: ${routingContract.producttype}, OrderType: ${routingContract.ordertype}, Duration: ${routingContract.duration}.`
      );
      return res.json({
        success: true,
        routingContract,
        algoState: buildScopedAlgoState(algoEngine.getState(), session),
      });
    }

    const allowedVarieties = new Set(['NORMAL', 'STOPLOSS', 'AMO', 'ROBO']);
    const allowedExchanges = new Set(['AUTO', 'NFO', 'NSE', 'BSE', 'BFO', 'MCX']);
    const allowedProducts = new Set(['INTRADAY', 'CARRYFORWARD', 'DELIVERY']);
    const allowedOrderTypes = new Set(['MARKET', 'LIMIT', 'STOPLOSS_LIMIT', 'STOPLOSS_MARKET']);
    const allowedDurations = new Set(['DAY', 'IOC']);

    const updates: Record<string, string> = {};
    if (allowedVarieties.has(variety)) updates.variety = variety;
    if (allowedExchanges.has(exchange)) updates.exchange = exchange;
    if (allowedProducts.has(producttype)) updates.producttype = producttype;
    if (allowedOrderTypes.has(ordertype)) updates.ordertype = ordertype;
    if (allowedDurations.has(duration)) updates.duration = duration;

    const routingContract = angelBrokerService.updateRoutingContract(updates);

    const riskUpdates: {
      targetPct?: number;
      stopLossPct?: number;
      trailingStopLossEnabled?: boolean;
    } = {};
    if (typeof targetPct === 'number' && !Number.isNaN(targetPct) && targetPct >= 0.1 && targetPct <= 50) {
      riskUpdates.targetPct = Number(targetPct.toFixed(2));
    }
    if (typeof stopLossPct === 'number' && !Number.isNaN(stopLossPct) && stopLossPct >= 0.1 && stopLossPct <= 50) {
      riskUpdates.stopLossPct = Number(stopLossPct.toFixed(2));
    }
    if (typeof trailingStopLossEnabled === 'boolean') {
      riskUpdates.trailingStopLossEnabled = trailingStopLossEnabled;
    }
    if (Object.keys(riskUpdates).length > 0) {
      algoEngine.updateRiskSettings(riskUpdates);
    }

    const updatedState = algoEngine.getState();
    algoEngine.addSessionLog(
      'ANGEL_ONE',
      'EVALUATING',
      'SMARTAPI ROUTING CONTRACT MANUALLY UPDATED.',
      `Variety: ${routingContract.variety} · Exchange: ${routingContract.exchange} · Product: ${routingContract.producttype} · Execution: ${routingContract.ordertype} · Duration: ${routingContract.duration} · Target: +${updatedState.targetPct}% · SL: -${updatedState.stopLossPct}%.`
    );

    res.json({
      success: true,
      routingContract,
      algoState: buildScopedAlgoState(algoEngine.getState(), session),
    });
  });

  // ============================================================================
  // Profit Bull Automated NSE F&O Intraday Trading Endpoints (/api/fo/*)
  // ============================================================================
  app.get('/api/fo/dashboard', (req, res) => {
    try {
      const session = (req as any).authSession;
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      const dashboard = foTradingEngine.getDashboardForSession(session, state, quoteLtpMap);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'FO_DASHBOARD_ERROR',
        error: err?.message || 'Failed to load F&O dashboard.',
      });
    }
  });

  // ============================================================================
  // SUBSCRIBER DAILY PROFIT LOCK-IN & DYNAMIC TSL CONFIG ENDPOINTS
  // ============================================================================
  app.get('/api/profit-lock/config', (req, res) => {
    try {
      const session = (req as any).authSession;
      const subId = resolveAccountSubscriberId(session);
      const userConfig = profitLockMtmEngine.getSubscriberConfig(subId);
      const globalConfig = profitLockMtmEngine.getGlobalRules();
      const effective = profitLockMtmEngine.getEffectiveParameters(subId);
      const intradayState = profitLockMtmEngine.getOrInitIntradayState(subId);
      res.json({
        success: true,
        userConfig,
        globalConfig,
        effective,
        intradayState,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load Daily Profit Lock configuration.',
      });
    }
  });

  app.post('/api/profit-lock/config', (req, res) => {
    try {
      const session = (req as any).authSession;
      const body = req.body || {};
      const subId = resolveAccountSubscriberId(session);
      const isAdmin = session?.role === 'ADMIN';
      const saved = profitLockMtmEngine.updateSubscriberConfig({
        userId: subId,
        patch: {
          dailyTargetAmount:
            body.dailyTargetAmount !== undefined ? Number(body.dailyTargetAmount) : undefined,
          slippageBuffer:
            body.slippageBuffer !== undefined ? Number(body.slippageBuffer) : undefined,
          trailingMode: body.trailingMode,
          stepTriggerIncrement:
            body.stepTriggerIncrement !== undefined ? Number(body.stepTriggerIncrement) : undefined,
          stepFloorIncrement:
            body.stepFloorIncrement !== undefined ? Number(body.stepFloorIncrement) : undefined,
          trailingBuffer:
            body.trailingBuffer !== undefined ? Number(body.trailingBuffer) : undefined,
        },
        actorRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
        actorEmail: session?.email || session?.mobileNumber || subId,
      });

      const effective = profitLockMtmEngine.getEffectiveParameters(subId);
      // Keep legacy FO_Strategy_Config target column synchronized
      try {
        foTradingEngine.updateDailyProfitTarget({
          targetInr: effective.effectiveDailyTarget,
          scope: 'SUBSCRIBER',
          subscriberId: subId,
          changedByRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
          changedByIdentifier: session?.mobileNumber || session?.email || subId,
        });
      } catch {
        // Non-fatal legacy sync
      }

      subscriptionService.logAudit({
        actorEmail: session?.email || session?.mobileNumber || subId,
        actorRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
        action: 'PROFIT_LOCK_TSL_CONFIG_UPDATED',
        entityType: 'Subscriber_Profit_Lock_Config',
        entityId: subId,
        details: { saved, effective },
        ipAddress: req.ip,
      });

      res.json({
        success: true,
        userConfig: saved,
        globalConfig: profitLockMtmEngine.getGlobalRules(),
        effective,
        intradayState: profitLockMtmEngine.getOrInitIntradayState(subId),
      });
    } catch (err: any) {
      const status = String(err?.message || '').toLowerCase().includes('managed by admin')
        ? 403
        : err?.statusCode || 400;
      res.status(status).json({
        success: false,
        error: err?.message || 'Failed to update Daily Profit Lock configuration.',
      });
    }
  });

  app.post('/api/fo/daily-profit-target', (req, res) => {
    try {
      const session = (req as any).authSession;
      const body = req.body || {};
      const subId = resolveAccountSubscriberId(session);
      const targetInr = Number(body.dailyTargetAmount ?? body.dailyProfitTargetInr);
      const isAdmin = session?.role === 'ADMIN';
      const trailingMode =
        body.trailingMode === 'FIXED_BUFFER' || body.profitTrailMode === 'FIXED_BUFFER'
          ? 'FIXED_BUFFER'
          : body.trailingMode === 'STEP_TRAIL' || body.profitTrailMode === 'STEP_TRAIL'
          ? 'STEP_TRAIL'
          : undefined;
      const result = foTradingEngine.updateDailyProfitTarget({
        targetInr,
        scope: 'SUBSCRIBER',
        subscriberId: subId,
        changedByRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
        changedByIdentifier: session?.mobileNumber || session?.email || subId,
        trailingMode,
        trailStepTriggerInr:
          body.trailStepTriggerInr !== undefined ? Number(body.trailStepTriggerInr) : undefined,
        trailStepRaiseInr:
          body.trailStepRaiseInr !== undefined ? Number(body.trailStepRaiseInr) : undefined,
        trailingBufferInr:
          body.trailingBufferInr !== undefined ? Number(body.trailingBufferInr) : undefined,
        slippageBufferInr:
          body.slippageBufferInr !== undefined ? Number(body.slippageBufferInr) : undefined,
      });
      subscriptionService.logAudit({
        actorEmail: session?.email || session?.mobileNumber || subId,
        actorRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
        action: 'DAILY_PROFIT_TARGET_UPDATED',
        entityType: 'Daily_Profit_Target',
        entityId: subId,
        details: {
          previousTargetInr: result.previousTargetInr,
          updatedTargetInr: result.dailyProfitTargetInr,
          profitLockConfig: result.profitLockConfig,
          scope: 'SUBSCRIBER',
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      const dashboard = foTradingEngine.getDashboardForSession(session, state, quoteLtpMap);
      res.json({
        success: true,
        dailyProfitTargetInr: result.dailyProfitTargetInr,
        dailyTargetAmount: result.dailyProfitTargetInr,
        profitLockConfig: result.profitLockConfig,
        historyEntry: result.historyEntry,
        dashboard,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to update Daily Target Amount.',
      });
    }
  });

  app.post('/api/fo/execute-signal', async (req, res) => {
    try {
      if (tradingModeService.isModeTransitionGuardActive()) {
        return res.status(409).json({
          success: false,
          error: 'Trading Mode transition in progress. Order held briefly to prevent duplicate execution.',
        });
      }
      const session = (req as any).authSession;
      const body = req.body || {};
      const subId = resolveAccountSubscriberId(session);
      const result = await foTradingEngine.executeSignalForAccount({
        subscriberId: subId,
        subscriberEmail: session?.email,
        subscriberName: session?.fullName,
        subscriberMobile: session?.mobileNumber,
        signal: {
          signalId: body.signalId,
          symbol: body.symbol,
          name: body.name,
          optionType:
            body.optionType === 'PE' ? 'PE' : body.optionType === 'FUT' ? 'FUT' : 'CE',
          tradeSide: body.tradeSide === 'SELL' ? 'SELL' : 'BUY',
          strikePrice: typeof body.strikePrice === 'number' ? body.strikePrice : undefined,
          optionSymbol: body.optionSymbol,
          lotSize: typeof body.lotSize === 'number' ? body.lotSize : undefined,
          underlyingSpot: typeof body.underlyingSpot === 'number' ? body.underlyingSpot : undefined,
          entryPrice: typeof body.entryPrice === 'number' ? body.entryPrice : undefined,
          isValidSignal: body.isValidSignal,
          productType: body.productType || body.producttype,
        },
        requestedLots: typeof body.lots === 'number' ? body.lots : undefined,
        bypassValidSignalCheck: Boolean(body.bypassValidSignalCheck && session?.role === 'ADMIN'),
      });
      marketEngine.invalidateCache();
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      res.status(201).json({
        success: true,
        trade: result.trade,
        session: result.session,
        dashboard: foTradingEngine.getDashboardForSession(session, state, quoteLtpMap),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'FO_EXECUTION_BLOCKED',
        error: err?.message || 'Order blocked by F&O risk rules.',
      });
    }
  });

  app.post('/api/fo/auto-execute', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const body = req.body || {};
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      const subId = resolveAccountSubscriberId(session);
      const result = await foTradingEngine.autoExecuteNextSignal({
        subscriberId: subId,
        subscriberEmail: session?.email,
        subscriberName: session?.fullName,
        subscriberMobile: session?.mobileNumber,
        tradeSide: body.tradeSide === 'SELL' ? 'SELL' : 'BUY',
        preferredCategory:
          body.category === 'NIFTY' ||
          body.category === 'BANKNIFTY' ||
          body.category === 'FO_STOCK' ||
          body.category === 'COMMODITY'
            ? body.category
            : undefined,
        scannerState: state,
        universeLtpMap: quoteLtpMap,
      });
      marketEngine.invalidateCache();
      res.status(201).json({
        success: true,
        trade: result.trade,
        session: result.session,
        signal: result.signal,
        dashboard: foTradingEngine.getDashboardForSession(session, state, quoteLtpMap),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'FO_AUTO_EXECUTE_BLOCKED',
        error: err?.message || 'Unable to auto-execute next signal.',
      });
    }
  });

  // High-Volume Top-2 Automatic Trade Execution (Max 2 active trades at a time, duplicate & API health guarded)
  app.post('/api/fo/auto-execute-top2', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const body = req.body || {};
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      const subId = resolveAccountSubscriberId(session);
      const result = await foTradingEngine.autoExecuteTop2HighVolume({
        subscriberId: subId,
        subscriberEmail: session?.email,
        subscriberName: session?.fullName,
        subscriberMobile: session?.mobileNumber,
        tradeSide: body.tradeSide === 'SELL' ? 'SELL' : body.tradeSide === 'BUY' ? 'BUY' : undefined,
        scannerState: state,
        universeLtpMap: quoteLtpMap,
      });

      subscriptionService.logAudit({
        actorEmail: session?.email || 'system',
        actorRole: session?.role || 'SUBSCRIBER',
        action: 'FO_AUTO_EXECUTE_TOP2',
        targetEmail: session?.email || null,
        entityType: 'Subscriber_Trade_History',
        details: {
          subscriberId: subId,
          executedCount: result.executedTrades.length,
          tradeIds: result.executedTrades.map((t) => t.id),
          skippedReasons: result.skippedReasons,
        },
        ipAddress: req.ip,
      });

      marketEngine.invalidateCache();
      res.status(201).json({
        success: true,
        executedTrades: result.executedTrades,
        skippedReasons: result.skippedReasons,
        top2Signals: result.top2Signals,
        session: result.session,
        apiHealth: result.apiHealth,
        dashboard: foTradingEngine.getDashboardForSession(session, state, quoteLtpMap),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'FO_TOP2_AUTO_EXECUTE_BLOCKED',
        error: err?.message || 'Unable to auto-execute Top 2 high-volume trades.',
      });
    }
  });

  app.post('/api/fo/close-position', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { tradeId, exitPrice, status } = req.body || {};
      const result = await foTradingEngine.closeFOTrade({
        tradeId: String(tradeId || ''),
        session,
        exitPrice: typeof exitPrice === 'number' ? exitPrice : undefined,
        status:
          status === 'TARGET_HIT' ||
          status === 'SL_HIT' ||
          status === 'MANUAL_EXIT' ||
          status === 'SQUARED_OFF'
            ? status
            : undefined,
      });
      marketEngine.invalidateCache();
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      res.json({
        success: true,
        trade: result.trade,
        session: result.session,
        dashboard: foTradingEngine.getDashboardForSession(session, state, quoteLtpMap),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'FO_CLOSE_FAILED',
        error: err?.message || 'Failed to close F&O position.',
      });
    }
  });

  app.post(['/api/fo/square-off', '/api/fo/verify-squareoff'], async (req, res) => {
    try {
      const session = (req as any).authSession;
      const subId = resolveAccountSubscriberId(session);
      const verification = await foTradingEngine.verifySquareOffWithBroker(
        subId,
        undefined,
        session?.fullName
      );
      marketEngine.invalidateCache();
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      res.json({
        success: true,
        verification,
        session: verification.session,
        dashboard: foTradingEngine.getDashboardForSession(session, state, quoteLtpMap),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'FO_SQUAREOFF_ERROR',
        error: err?.message || 'Failed to square off and verify broker positions.',
      });
    }
  });

  app.post('/api/fo/reset-next-day', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const subId = resolveAccountSubscriberId(session);
      const nextTradingDate =
        typeof req.body?.nextTradingDate === 'string' && req.body.nextTradingDate.trim()
          ? req.body.nextTradingDate.trim()
          : undefined;
      const resetSession = await foTradingEngine.resetTradingRulesForNextDay(subId, nextTradingDate);
      marketEngine.invalidateCache();
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      res.json({
        success: true,
        session: resetSession,
        dashboard: foTradingEngine.getDashboardForSession(session, state, quoteLtpMap),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'FO_RESET_ERROR',
        error: err?.message || 'Failed to reset trading rules for next trading day.',
      });
    }
  });

  // ============================================================================
  // Dedicated Paper Trading Option Dashboard Endpoints (/api/paper/*)
  // Strictly isolated PAPER_TRADING mode — zero orders sent to Angel One SmartAPI
  // ============================================================================
  const buildPaperDashboardPayload = (session: any) => {
    const subId = resolveAccountSubscriberId(session);
    const state = marketEngine.refreshMarketData(false);
    const quoteLtpMap = buildQuoteLtpMap(state);
    const config = foTradingEngine.getStrategyConfig(session?.role === 'ADMIN' ? undefined : subId);
    const paperProjection = tradeHistoryService.getPaperTradingProjection(subId, quoteLtpMap, {
      nifty: state.nifty50?.ltp,
      bankNifty: state.bankNifty?.ltp,
    });
    const signals = foTradingEngine.generateFOSignals(state, config);
    return {
      ...paperProjection,
      signals,
      fixedLots: config.fixedLots,
      riskRewardRatio: config.riskRewardRatio,
      stopLossPct: config.stopLossPct,
      targetPct: config.targetPct,
    };
  };

  app.get('/api/paper/dashboard', (req, res) => {
    try {
      const session = (req as any).authSession;
      const dashboard = buildPaperDashboardPayload(session);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load Paper Trading dashboard.',
      });
    }
  });

  app.post('/api/paper/execute-signal', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const body = req.body || {};
      const subId = resolveAccountSubscriberId(session);
      const result = await foTradingEngine.executeSignalForAccount({
        subscriberId: subId,
        subscriberEmail: session?.email,
        subscriberName: session?.fullName,
        subscriberMobile: session?.mobileNumber,
        signal: {
          signalId: body.signalId,
          symbol: body.symbol,
          name: body.name,
          optionType:
            body.optionType === 'PE' ? 'PE' : body.optionType === 'FUT' ? 'FUT' : 'CE',
          tradeSide: body.tradeSide === 'SELL' ? 'SELL' : 'BUY',
          strikePrice: typeof body.strikePrice === 'number' ? body.strikePrice : undefined,
          optionSymbol: body.optionSymbol,
          lotSize: typeof body.lotSize === 'number' ? body.lotSize : undefined,
          underlyingSpot: typeof body.underlyingSpot === 'number' ? body.underlyingSpot : undefined,
          entryPrice: typeof body.entryPrice === 'number' ? body.entryPrice : undefined,
          isValidSignal: true,
          productType: 'INTRADAY',
        },
        requestedLots: typeof body.lots === 'number' ? body.lots : 1,
        bypassValidSignalCheck: true,
        forceExecutionMode: 'PAPER_TRADING',
      });
      res.status(201).json({
        success: true,
        trade: result.trade,
        dashboard: buildPaperDashboardPayload(session),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        errorCode: err?.errorCode || 'PAPER_EXECUTION_ERROR',
        error: err?.message || 'Failed to place paper option trade.',
      });
    }
  });

  app.post('/api/paper/close-position', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const tradeId = String(req.body?.tradeId || '').trim();
      if (!tradeId) {
        return res.status(400).json({ success: false, error: 'tradeId is required.' });
      }
      const existing = tradeHistoryService.getTradeById(tradeId);
      if (!existing || existing.executionMode !== 'PAPER_TRADING') {
        return res.status(404).json({
          success: false,
          error: 'Paper trading position not found.',
        });
      }
      const subId = resolveAccountSubscriberId(session);
      if (session?.role !== 'ADMIN' && existing.subscriberId !== subId) {
        return res.status(403).json({
          success: false,
          error: 'Access denied: You can only close your own paper positions.',
        });
      }
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      const closed = await foTradingEngine.closeFOTrade({
        tradeId,
        session: { ...session, subscriberId: subId },
        exitPrice:
          typeof req.body?.exitPrice === 'number' && req.body.exitPrice > 0
            ? req.body.exitPrice
            : undefined,
        status: 'MANUAL_EXIT',
      });
      res.json({
        success: true,
        trade: closed.trade,
        dashboard: buildPaperDashboardPayload(session),
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to close paper position.',
      });
    }
  });

  app.post('/api/paper/square-off', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const subId = resolveAccountSubscriberId(session);
      const state = marketEngine.refreshMarketData(false);
      const quoteLtpMap = buildQuoteLtpMap(state);
      const proj = tradeHistoryService.getPaperTradingProjection(subId, quoteLtpMap, {
        nifty: state.nifty50?.ltp,
        bankNifty: state.bankNifty?.ltp,
      });
      let closedCount = 0;
      for (const pos of proj.activePositions) {
        await foTradingEngine.closeFOTrade({
          tradeId: pos.id,
          session: { ...session, subscriberId: subId },
          exitPrice: pos.currentOptionPremium ?? pos.currentPrice,
          status: 'SQUARED_OFF',
        });
        closedCount++;
      }
      res.json({
        success: true,
        closedCount,
        dashboard: buildPaperDashboardPayload(session),
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to square off paper positions.',
      });
    }
  });

  app.post('/api/paper/reset', (req, res) => {
    try {
      const session = (req as any).authSession;
      const subId = resolveAccountSubscriberId(session);
      const clearedCount = tradeHistoryService.resetPaperTradesForSubscriber(subId);
      res.json({
        success: true,
        clearedCount,
        message: `Paper trading ledger reset (${clearedCount} simulated trade(s) archived). Angel One live API records are untouched.`,
        dashboard: buildPaperDashboardPayload(session),
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to reset paper trading session.',
      });
    }
  });

  // Real-Time Admin Console SSE stream (supports EventSource ?token= or Authorization Bearer header)
  app.get('/api/admin/events', adminRateLimiter, (req, res) => {
    const token = extractEventStreamToken(req);
    const auth = subscriptionService.authenticateToken(token);
    if (!auth.valid || !auth.session || !auth.payload) {
      return res.status(401).json({
        success: false,
        errorCode: auth.errorCode || 'AUTH_REQUIRED',
        error: auth.errorMessage || 'Admin authentication required.',
      });
    }
    if (auth.session.role !== 'ADMIN' || auth.session.accessLevel !== 'ADMIN_FULL') {
      return res.status(403).json({
        success: false,
        errorCode: 'ADMIN_FORBIDDEN',
        error: 'Administrator privileges are required to access this stream.',
      });
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    try {
      const counts = subscriptionService.getAdminSummaryCounts();
      res.write(
        `event: connected\ndata: ${JSON.stringify({
          type: 'CONNECTED',
          ...counts,
        })}\n\n`
      );
    } catch {
      res.write(`event: connected\ndata: ${JSON.stringify({ type: 'CONNECTED' })}\n\n`);
    }

    const onRealtimeChange = (evt: SubscriptionRealtimeEvent) => {
      if (res.writableEnded) return;
      res.write(`event: sync\ndata: ${JSON.stringify(evt)}\n\n`);
    };

    subscriptionEvents.on('change', onRealtimeChange);
    const keepAlive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      subscriptionEvents.off('change', onRealtimeChange);
      if (!res.writableEnded) res.end();
    });
  });

  // ============================================================================
  // BSE SENSEX OPTIONS Trading Segment Endpoints (/api/sensex/*)
  // Protected by requireActiveSubscriptionOrAdmin; strict per-subscriber isolation
  // ============================================================================
  const buildSensexActor = (session: any) => ({
    subscriberId: resolveAccountSubscriberId(session),
    email: String(session?.email || 'subscriber'),
    fullName: String(session?.fullName || session?.email || 'Trader'),
    role: (session?.role === 'ADMIN' ? 'ADMIN' : 'SUBSCRIBER') as 'ADMIN' | 'SUBSCRIBER',
  });

  app.get('/api/sensex/dashboard', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const expiryRaw =
        typeof req.query.expiry === 'string' && req.query.expiry.trim()
          ? req.query.expiry.trim()
          : null;
      const forceRefresh = String(req.query.refresh || '').trim() === '1';
      const dashboard = await sensexOptionsEngine.getDashboardData(actor, {
        expiryRaw,
        forceRefresh,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to load SENSEX Options dashboard.',
      });
    }
  });

  app.post('/api/sensex/refresh', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const expiryRaw =
        typeof req.body?.expiryRaw === 'string' && req.body.expiryRaw.trim()
          ? req.body.expiryRaw.trim()
          : null;
      const dashboard = await sensexOptionsEngine.getDashboardData(actor, {
        expiryRaw,
        forceRefresh: true,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to refresh live SENSEX market data.',
      });
    }
  });

  app.post('/api/sensex/execute', async (req, res) => {
    try {
      if (tradingModeService.isModeTransitionGuardActive()) {
        return res.status(409).json({
          success: false,
          error: 'Trading Mode transition in progress. Order held briefly to prevent duplicate execution.',
        });
      }
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const body = req.body || {};
      const trade = await sensexOptionsEngine.executeSignal(actor, {
        signalId: typeof body.signalId === 'string' ? body.signalId : undefined,
        tradingsymbol: typeof body.tradingsymbol === 'string' ? body.tradingsymbol : undefined,
        lots: body.lots !== undefined ? Number(body.lots) : undefined,
        orderType: body.orderType === 'LIMIT' || body.orderType === 'MARKET' ? body.orderType : undefined,
      });
      const dashboard = await sensexOptionsEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, trade, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'SENSEX order execution blocked.',
      });
    }
  });

  app.post('/api/sensex/close-position', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const tradeId = String(req.body?.tradeId || '').trim();
      if (!tradeId) {
        return res.status(400).json({ success: false, error: 'tradeId is required.' });
      }
      const trade = await sensexOptionsEngine.closePosition(actor, tradeId, 'Manual Exit', 'MANUAL_EXIT');
      const dashboard = await sensexOptionsEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, trade, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Unable to exit SENSEX position.',
      });
    }
  });

  app.post('/api/sensex/square-off', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const result = await sensexOptionsEngine.squareOffOpenPositions(
        actor,
        'SELF',
        'Subscriber Requested Same-Day Square-Off'
      );
      const dashboard = await sensexOptionsEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, ...result, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to square off open SENSEX positions.',
      });
    }
  });

  app.post('/api/sensex/backtest', async (req, res) => {
    try {
      const body = req.body || {};
      const backtest = await sensexOptionsEngine.runBacktest({
        riskPerTradeInr:
          body.riskPerTradeInr !== undefined ? Number(body.riskPerTradeInr) : undefined,
        riskRewardRatio:
          body.riskRewardRatio !== undefined ? Number(body.riskRewardRatio) : undefined,
        stopLossPct: body.stopLossPct !== undefined ? Number(body.stopLossPct) : undefined,
        trailingStopLossEnabled:
          typeof body.trailingStopLossEnabled === 'boolean'
            ? body.trailingStopLossEnabled
            : undefined,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, backtest });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to run SENSEX Options backtest.',
      });
    }
  });

  // ============================================================================
  // HIGH VOLUME OPTIONS & STRIKE PREMIUM-WISE TRAILING SL (/api/high-volume-options/*)
  // Live Data Source: https://www.nseindia.in/option-chain (Fail-closed when unavailable)
  // Protected by requireActiveSubscriptionOrAdmin; strict per-subscriber isolation
  // ============================================================================
  app.get('/api/high-volume-options/dashboard', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const forceRefresh = String(req.query.refresh || '').trim() === '1';
      const dashboard = await highVolumeOptionsEngine.getDashboardData(actor, { forceRefresh });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to load High Volume Options dashboard.',
      });
    }
  });

  app.post('/api/high-volume-options/refresh', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const dashboard = await highVolumeOptionsEngine.getDashboardData(actor, {
        forceRefresh: true,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to refresh NSE Option Chain data.',
      });
    }
  });

  app.post('/api/high-volume-options/execute', async (req, res) => {
    try {
      if (tradingModeService.isModeTransitionGuardActive()) {
        return res.status(409).json({
          success: false,
          error: 'Trading Mode transition in progress. Order held briefly to prevent duplicate execution.',
        });
      }
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const symbol = String(req.body?.symbol || '').trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9&-]{2,20}$/.test(symbol)) {
        return res.status(400).json({ success: false, error: 'Valid NSE option symbol is required.' });
      }
      const lots = req.body?.lots !== undefined ? Number(req.body.lots) : undefined;
      const position = await highVolumeOptionsEngine.executeConfirmedSignal(actor, { symbol, lots });
      const dashboard = await highVolumeOptionsEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, position, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'High Volume Options order blocked.',
      });
    }
  });

  app.post('/api/high-volume-options/close', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const tradeId = String(req.body?.tradeId || '').trim();
      if (!tradeId) {
        return res.status(400).json({ success: false, error: 'tradeId is required.' });
      }
      const position = await highVolumeOptionsEngine.closePosition(
        actor,
        tradeId,
        'Manual exit requested'
      );
      const dashboard = await highVolumeOptionsEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, position, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to exit High Volume Options position.',
      });
    }
  });

  // ============================================================================
  // STRICT DIRECTIONAL MOMENTUM STRATEGY (/api/directional-momentum/*)
  // 1m & 5m VWAP + EMA 9/21 + HH/HL & LH/LL + RSI + False-Breakout Guards + ATM/ITM-1
  // Protected by requireActiveSubscriptionOrAdmin; only QUALIFIED setups execute
  // ============================================================================
  app.get('/api/directional-momentum/dashboard', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const forceRefresh = String(req.query.refresh || '').trim() === '1';
      const dashboard = await directionalMomentumEngine.getDashboardData(actor, { forceRefresh });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to load Directional Momentum dashboard.',
      });
    }
  });

  app.post('/api/directional-momentum/refresh', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const dashboard = await directionalMomentumEngine.getDashboardData(actor, {
        forceRefresh: true,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to refresh Directional Momentum scanner.',
      });
    }
  });

  app.post('/api/directional-momentum/execute', async (req, res) => {
    try {
      if (tradingModeService.isModeTransitionGuardActive()) {
        return res.status(409).json({
          success: false,
          error: 'Trading Mode transition in progress. Order held briefly to prevent duplicate execution.',
        });
      }
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const symbol = String(req.body?.symbol || '').trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9&-]{2,20}$/.test(symbol)) {
        return res.status(400).json({ success: false, error: 'Valid F&O symbol is required.' });
      }
      const lots = req.body?.lots !== undefined ? Number(req.body.lots) : undefined;
      const position = await directionalMomentumEngine.executeQualifiedSignal(actor, { symbol, lots });
      const dashboard = await directionalMomentumEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, position, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Directional Momentum order rejected.',
      });
    }
  });

  app.post('/api/directional-momentum/close', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const tradeId = String(req.body?.tradeId || '').trim();
      if (!tradeId) {
        return res.status(400).json({ success: false, error: 'tradeId is required.' });
      }
      const position = await directionalMomentumEngine.closePosition(actor, tradeId, 'Manual exit');
      const dashboard = await directionalMomentumEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, position, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to close Directional Momentum position.',
      });
    }
  });

  // ============================================================================
  // UPGRADED PRECISION AUTO-TRADING ENGINE & 3-STAGE EXIT MANAGER (/api/precision-engine/*)
  // ============================================================================
  app.get('/api/precision-engine/dashboard', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const forceRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
      const dashboard = await precisionTradingEngine.getDashboardData(actor, { forceRefresh });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to fetch Precision Auto-Trading dashboard.',
      });
    }
  });

  app.post('/api/precision-engine/refresh', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const dashboard = await precisionTradingEngine.getDashboardData(actor, { forceRefresh: true });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to refresh Precision scanner.',
      });
    }
  });

  app.post('/api/precision-engine/execute', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const symbol = String(req.body?.symbol || '').trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9&-]{2,20}$/.test(symbol)) {
        return res.status(400).json({ success: false, error: 'Valid index symbol is required.' });
      }
      const position = await precisionTradingEngine.executeQualifiedSignal({ symbol, actor });
      const dashboard = await precisionTradingEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, position, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Precision signal order rejected.',
      });
    }
  });

  app.post('/api/precision-engine/close', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const tradeId = String(req.body?.tradeId || '').trim();
      if (!tradeId || tradeId.length > 64) {
        return res.status(400).json({ success: false, error: 'Valid tradeId is required.' });
      }
      const position = await precisionTradingEngine.closePositionById(
        tradeId,
        actor,
        'Manual exit via Precision Dashboard'
      );
      const dashboard = await precisionTradingEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, position, dashboard });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to close Precision position.',
      });
    }
  });

  app.post('/api/precision-engine/simulate-paper-stages', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actor = buildSensexActor(session);
      const result = await precisionTradingEngine.runPaperThreeStageSimulation(actor);
      const dashboard = await precisionTradingEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, simulation: result, dashboard });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Paper 3-Stage Exit simulation failed.',
      });
    }
  });

  // ============================================================================
  // INTRADAY NIFTY 50 STOCK SELECTION & ATM OPTIONS EXECUTION MODULE
  // ============================================================================
  app.get('/api/nifty50-sector-options/dashboard', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const forceRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
      const actorCtx = session?.subscriberId
        ? { subscriberId: session.subscriberId, email: session.email, role: session.role }
        : undefined;
      const dashboard = await nifty50SectorOptionsEngine.getDashboardData({
        forceRefresh,
        actorCtx,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load Nifty 50 Sector ATM Options dashboard.',
      });
    }
  });

  app.post('/api/nifty50-sector-options/refresh', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actorCtx = session?.subscriberId
        ? { subscriberId: session.subscriberId, email: session.email, role: session.role }
        : undefined;
      const dashboard = await nifty50SectorOptionsEngine.getDashboardData({
        forceRefresh: true,
        actorCtx,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dashboard });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to refresh Nifty 50 Sector ATM Options scanner.',
      });
    }
  });

  app.post('/api/nifty50-sector-options/execute', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const symbol = String(req.body?.symbol || '').trim().toUpperCase();
      if (!symbol || !/^[A-Z0-9&-]{2,20}$/.test(symbol)) {
        return res.status(400).json({ success: false, error: 'Valid Nifty 50 stock symbol is required.' });
      }
      const requestedLotsRaw = req.body?.lots !== undefined ? Number(req.body.lots) : undefined;
      if (requestedLotsRaw !== undefined && (!Number.isFinite(requestedLotsRaw) || requestedLotsRaw < 2 || requestedLotsRaw > 100)) {
        return res.status(400).json({ success: false, error: 'Lots must be a number between 2 and 100 (even minimum 2 lots enforced).' });
      }
      const productTypeRaw = req.body?.productType;
      const productType =
        productTypeRaw === 'CARRYFORWARD' || productTypeRaw === 'INTRADAY'
          ? productTypeRaw
          : undefined;
      const actorCtx = session?.subscriberId
        ? { subscriberId: session.subscriberId, email: session.email, role: session.role }
        : undefined;

      const position = await nifty50SectorOptionsEngine.executeCandidateOrder({
        symbol,
        requestedLots: requestedLotsRaw,
        productType,
        actorEmail: session?.email || 'subscriber',
        actorCtx,
      });
      const dashboard = await nifty50SectorOptionsEngine.getDashboardData({
        forceRefresh: false,
        actorCtx,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, position, dashboard });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Unable to execute Nifty 50 ATM Options order.',
      });
    }
  });

  app.post('/api/nifty50-sector-options/close', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const positionId = String(req.body?.positionId || '').trim();
      if (!positionId || positionId.length > 80) {
        return res.status(400).json({ success: false, error: 'Valid positionId is required.' });
      }
      const actorCtx = session?.subscriberId
        ? { subscriberId: session.subscriberId, email: session.email, role: session.role }
        : undefined;
      const position = await nifty50SectorOptionsEngine.closePositionById(
        positionId,
        'Manual Exit via Nifty 50 Sector Options Dashboard',
        actorCtx
      );
      const dashboard = await nifty50SectorOptionsEngine.getDashboardData({
        forceRefresh: false,
        actorCtx,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, position, dashboard });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Unable to close position.',
      });
    }
  });

  app.post('/api/nifty50-sector-options/square-off', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const actorCtx = session?.subscriberId
        ? { subscriberId: session.subscriberId, email: session.email, role: session.role }
        : undefined;
      const result = await nifty50SectorOptionsEngine.executeEodSquareOffAndCancelPending(
        'Manual Square-Off & Pending Trigger Cancellation',
        actorCtx
      );
      const dashboard = await nifty50SectorOptionsEngine.getDashboardData({
        forceRefresh: false,
        actorCtx,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, result, dashboard });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Square-off failed.',
      });
    }
  });

  // Integrated Multi-Engine Qualified Trade Opportunities (Top Opportunities Card)
  app.get('/api/integrated-opportunities', async (req, res) => {
    try {
      const rawLimit = Number(req.query.limit ?? 12);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(30, Math.floor(rawLimit))) : 12;
      const forceRefresh =
        String(req.query.refresh || '').trim() === '1' ||
        String(req.query.refresh || '').trim().toLowerCase() === 'true';
      const result = await integratedQualificationEngine.evaluateIntegratedOpportunities({
        limit,
        forceRefresh,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (err: any) {
      res.status(err?.statusCode || 500).json({
        success: false,
        error: err?.message || 'Failed to evaluate integrated qualified opportunities.',
      });
    }
  });

  // Weekly Loss-Trade Self-Analysis trigger (Admin-authenticated OR Cloud Scheduler secret header).
  // Strictly analysis-only: creates a PENDING_APPROVAL proposal and NEVER modifies live rules.
  app.post('/api/admin/weekly-loss-analysis/run', adminRateLimiter, async (req, res) => {
    try {
      const schedulerHeader = String(req.headers['x-scheduler-secret'] || '').trim();
      const configuredSchedulerSecret = String(
        process.env.WEEKLY_ANALYSIS_SCHEDULER_SECRET || ''
      ).trim();

      let triggeredBy = '';
      let isManualRun = true;

      if (schedulerHeader && configuredSchedulerSecret) {
        const a = Buffer.from(schedulerHeader, 'utf8');
        const b = Buffer.from(configuredSchedulerSecret, 'utf8');
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          triggeredBy = 'cloud_scheduler';
          isManualRun = false;
        } else {
          return res.status(403).json({
            success: false,
            errorCode: 'INVALID_SCHEDULER_SECRET',
            error: 'Forbidden: invalid scheduler secret.',
          });
        }
      } else {
        const token = extractBearerToken(req);
        const auth = subscriptionService.authenticateToken(token, extractDeviceIdHeader(req));
        if (!auth.valid || !auth.session || !auth.payload) {
          return res.status(403).json({
            success: false,
            errorCode: 'ADMIN_FORBIDDEN',
            error: 'Administrator authentication or valid X-Scheduler-Secret is required.',
          });
        }
        if (auth.session.role !== 'ADMIN' || auth.session.accessLevel !== 'ADMIN_FULL') {
          return res.status(403).json({
            success: false,
            errorCode: 'ADMIN_FORBIDDEN',
            error: 'Administrator privileges are required to run weekly loss analysis.',
          });
        }
        triggeredBy = auth.session.email || 'admin';
        isManualRun = true;
      }

      const rawWindowMode = String(req.body?.windowMode || '').toUpperCase().trim();
      const windowMode = rawWindowMode === 'MON_FRI' ? 'MON_FRI' : 'ROLLING_7D';
      const proposal = await runWeeklyLossAnalysis({
        manualRun: isManualRun,
        triggeredBy,
        windowMode,
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        success: true,
        proposal,
      });
    } catch (err: any) {
      return res.status(err?.statusCode || 500).json({
        success: false,
        error: err?.message || 'Failed to run weekly loss-trade analysis.',
      });
    }
  });

  // Admin Subscription Management Endpoints (Strictly Admin Role Only)
  app.use('/api/admin', adminRateLimiter, requireAdmin);

  // Isolated Gamma Blast Engine Endpoints (Strictly Admin Role Only; isolated from webhooks & webhookAtrSlWatcher)
  app.get('/api/gamma-blast/status', adminRateLimiter, requireAdmin, (_req, res) => {
    try {
      return res.json(gammaBlastEngine.getStatus());
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to read Gamma Blast engine status.',
      });
    }
  });

  app.post('/api/gamma-blast/config', adminRateLimiter, requireAdmin, async (req, res) => {
    try {
      const session = (req as any).authSession;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const updated = await gammaBlastEngine.updateConfig(body, session?.email || 'admin');
      return res.json({
        success: true,
        config: updated,
        status: gammaBlastEngine.getStatus(),
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to update Gamma Blast configuration.',
      });
    }
  });

  app.post('/api/gamma-blast/square-off', adminRateLimiter, requireAdmin, async (req, res) => {
    try {
      const session = (req as any).authSession;
      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 120)
          : 'Manual Emergency Square-Off';
      const result = await gammaBlastEngine.squareOffAllGammaPositions(
        reason,
        session?.email || 'admin'
      );
      return res.json({
        success: result.failedCount === 0,
        ...result,
        status: gammaBlastEngine.getStatus(),
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to square off Gamma Blast positions.',
      });
    }
  });

  app.post('/api/gamma-blast/stop', adminRateLimiter, requireAdmin, async (req, res) => {
    try {
      const session = (req as any).authSession;
      const config = await gammaBlastEngine.forceStop(session?.email || 'admin');
      return res.json({
        success: true,
        config,
        status: gammaBlastEngine.getStatus(),
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to stop Gamma Blast engine.',
      });
    }
  });

  app.post('/api/admin/nifty50-sector-options/config', requireAdmin, async (req, res) => {
    try {
      const session = (req as any).authSession;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const config = nifty50SectorOptionsEngine.updateConfig(
        {
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          autoExecuteOnTrigger:
            typeof body.autoExecuteOnTrigger === 'boolean' ? body.autoExecuteOnTrigger : undefined,
          productType:
            body.productType === 'CARRYFORWARD' || body.productType === 'INTRADAY'
              ? body.productType
              : undefined,
          topSectorCount: body.topSectorCount === 1 ? 1 : body.topSectorCount === 2 ? 2 : undefined,
          requestedLots: body.requestedLots !== undefined ? Number(body.requestedLots) : undefined,
          triggerBasis:
            body.triggerBasis === 'EXTREME' || body.triggerBasis === 'OPEN'
              ? body.triggerBasis
              : undefined,
          stopLossBasis:
            body.stopLossBasis === 'EXTREME' || body.stopLossBasis === 'CLOSE'
              ? body.stopLossBasis
              : undefined,
        },
        session?.email || 'admin'
      );
      await mergeAdminConsoleStateInFirestore(
        { nifty50SectorOptionsConfig: config as unknown as Record<string, unknown> },
        session?.email || 'admin'
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Unable to update Nifty 50 Sector Options config.',
      });
    }
  });

  // Lightweight Admin summary counts read directly from Firestore `subscribers`
  app.get('/api/admin/summary', async (req, res) => {
    try {
      const summary = await subscriptionService.getAdminSummaryCountsFromFirestoreStrict();
      return sendJsonWithEtag(req, res, {
        success: true,
        summary,
        apiHealth: foTradingEngine.getApiHealthStatus(),
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 500;
      return res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'FIRESTORE_READ_FAILED',
        error: err?.message || 'Failed to read subscriber summary from Firestore.',
      });
    }
  });

  app.get('/api/admin/subscriptions', async (req, res) => {
    try {
      const dashboard = await subscriptionService.getAdminDashboardDataFromFirestoreStrict();
      return sendJsonWithEtag(req, res, dashboard);
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 500;
      return res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'FIRESTORE_READ_FAILED',
        error: err?.message || 'Failed to read subscribers from Firestore.',
      });
    }
  });

  app.post('/api/admin/approved-emails', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const {
        email,
        mobileNumber,
        fullName,
        status,
        isActive,
        notes,
        planCode,
        startDate,
        amountPaid,
        password,
      } = req.body || {};

      let record = subscriptionService.upsertApprovedEmail({
        actorEmail: session.email,
        email,
        mobileNumber,
        fullName,
        status,
        isActive: typeof isActive === 'boolean' ? isActive : undefined,
        notes,
        ipAddress: req.ip,
      });

      let assignedSubscription = null;
      if (
        (planCode === 'MONTHLY' || planCode === 'QUARTERLY') &&
        record.status === 'APPROVED' &&
        record.isActive
      ) {
        assignedSubscription = await subscriptionService.assignSubscriptionManually({
          actorEmail: session.email,
          mobileNumber: record.mobileNumber || undefined,
          email: record.email,
          fullName: record.fullName || undefined,
          planCode,
          startDate,
          amountPaid: typeof amountPaid === 'number' ? amountPaid : undefined,
          notes: notes || 'Assigned on subscriber approval',
          ipAddress: req.ip,
        });
      }

      // Immediately persist subscriber to Firestore `subscribers` and await confirmation
      await subscriptionService.persistSubscriberToFirestoreStrict(record.id, session.email);

      // If Admin supplied an initial password while adding/updating the subscriber, hash & persist it to Firestore
      if (typeof password === 'string' && password.trim().length > 0) {
        record = await subscriptionService.setSubscriberPasswordByAdmin({
          actorEmail: session.email,
          approvedId: record.id,
          password,
          ipAddress: req.ip,
        });
      }

      res.status(201).json({
        success: true,
        record,
        subscription: assignedSubscription,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode =
        err instanceof FirestorePersistenceError
          ? err.statusCode
          : typeof err?.statusCode === 'number'
          ? err.statusCode
          : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to save subscriber record.',
      });
    }
  });

  // Admin Set or Reset Subscriber Password (stored securely as scrypt hash in Firestore)
  app.post('/api/admin/subscribers/:id/password', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { password } = req.body || {};
      const record = await subscriptionService.setSubscriberPasswordByAdmin({
        actorEmail: session.email,
        approvedId: req.params.id,
        password: typeof password === 'string' ? password : '',
        ipAddress: req.ip,
      });

      res.json({
        success: true,
        message: 'Subscriber password updated and saved securely to Firestore.',
        record,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode =
        err instanceof FirestorePersistenceError
          ? err.statusCode
          : typeof err?.statusCode === 'number'
          ? err.statusCode
          : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'PASSWORD_UPDATE_FAILED',
        error: err?.message || 'Failed to update subscriber password.',
      });
    }
  });

  // Admin-only per-subscriber Auto-Trading ON/OFF control synced to Firestore in real time
  app.post('/api/admin/subscribers/:id/auto-trading', requireAdmin, async (req, res) => {
    try {
      const session = (req as any).authSession;
      if (typeof req.body?.enabled !== 'boolean') {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_AUTO_TRADING_FLAG',
          error: 'Boolean "enabled" flag is required.',
        });
      }
      const enabled = Boolean(req.body.enabled);
      const sysMasterCfg = systemTradingConfigService.getConfig();
      const globalConfig = foTradingEngine.getStrategyConfig();
      const masterAutoEnabled = Boolean(
        sysMasterCfg?.auto_trading_enabled ?? globalConfig.isAutoEnabled
      );
      const globalMode = tradingModeService.getMode();

      const result = await subscriptionService.setSubscriberAutoTradingByAdmin({
        actorEmail: session.email,
        approvedId: req.params.id,
        enabled,
        globalAutoTradingEnabled: masterAutoEnabled,
        executionMode: globalMode,
        ipAddress: req.ip,
      });

      if (result.subscriberId) {
        foTradingEngine.updateStrategyConfig(
          { isAutoEnabled: enabled },
          session.email,
          result.subscriberId
        );
      }

      res.json({
        success: true,
        record: result.record,
        subscriberId: result.subscriberId,
        autoTradingEnabled: enabled,
        globalAutoTradingEnabled: masterAutoEnabled,
        executionMode: globalMode,
        firestoreSynced: result.firestoreSynced,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode =
        typeof err?.statusCode === 'number' ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'SUBSCRIBER_AUTO_TRADING_UPDATE_FAILED',
        error: err?.message || 'Failed to update subscriber auto-trading permission.',
      });
    }
  });

  // Admin-only dedicated static proxy verification & 1-lot execution readiness check
  app.post('/api/admin/subscribers/:id/test-proxy-and-1lot', requireAdmin, async (req, res) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!targetId) {
        return res.status(400).json({
          success: false,
          error: 'Subscriber ID is required.',
        });
      }

      const db = getDb();
      const row = db
        .prepare(
          `SELECT a.id, a.email, a.full_name, a.auto_trading_enabled,
                  b.client_code, b.connection_status
           FROM Approved_Emails a
           LEFT JOIN Subscriber_Broker_APIs b ON LOWER(b.email) = LOWER(a.email)
           WHERE a.id = ? OR LOWER(a.email) = LOWER(?)
           LIMIT 1`
        )
        .get(targetId, targetId) as
        | {
            id: string;
            email: string;
            full_name: string | null;
            auto_trading_enabled: number | null;
            client_code: string | null;
            connection_status: string | null;
          }
        | undefined;

      const adminSession = (req as any).authSession;
      const isDirectAdminId = targetId.toUpperCase() === 'AACN805612';

      if (!row && !isDirectAdminId) {
        return res.status(404).json({
          success: false,
          error: 'Subscriber record not found.',
        });
      }

      const targetEmail = row?.email || adminSession?.email || '';
      const targetName = row?.full_name || (isDirectAdminId ? 'Administrator' : targetEmail);
      const targetClientCode = String(row?.client_code || (isDirectAdminId ? 'AACN805612' : ''))
        .trim()
        .toUpperCase();
      const isAdminTarget =
        isDirectAdminId ||
        (Boolean(row?.email) && subscriptionService.isAdminEmail(row!.email)) ||
        targetClientCode === 'AACN805612';

      const sysMasterCfg = systemTradingConfigService.getConfig();
      const globalConfig = foTradingEngine.getStrategyConfig();
      const masterAutoEnabled = Boolean(
        sysMasterCfg?.auto_trading_enabled ?? globalConfig.isAutoEnabled
      );
      const globalMode = tradingModeService.getMode();
      const requestedSymbol = String(req.body?.symbol || 'NIFTY').trim().toUpperCase();

      // Admin account (AACN805612) routes directly through Google Cloud NAT (asia-south1: 34.93.207.42).
      // Never require subscriber Firestore proxy fields or reference subscriber proxy records.
      if (isAdminTarget) {
        const brokerStatus = angelBrokerService.getStatus();
        const adminClientId =
          String(brokerStatus.clientCode || targetClientCode || 'AACN805612')
            .trim()
            .toUpperCase() || 'AACN805612';

        const connectivity = await angelBrokerService.verifyStaticOutboundIp(true);
        const reservedInfo = angelBrokerService.getReservedStaticIpInfo();
        const expectedIp =
          connectivity.registeredStaticIp || reservedInfo.ip || '34.93.207.42';
        const actualIp = connectivity.actualOutgoingIp || null;
        const ipMatch = Boolean(
          actualIp &&
            expectedIp &&
            actualIp === expectedIp &&
            connectivity.staticIpVerificationStatus === 'VERIFIED'
        );

        const sessionLive = angelBrokerService.hasVerifiedLiveSession();
        let rmsAvailable: number | null = null;
        let rmsError: string | null = null;
        let oneLotReady = false;
        let oneLotContract: string | null = null;
        let oneLotError: string | null = null;

        if (!sessionLive) {
          rmsError = 'Connect SmartAPI session using MPIN first';
          oneLotError = 'Connect SmartAPI session using MPIN first';
        } else {
          try {
            const rms = await angelBrokerService.fetchRMSBalance({ role: 'ADMIN' });
            rmsAvailable =
              typeof rms?.availableLimitMargin === 'number' && Number.isFinite(rms.availableLimitMargin)
                ? rms.availableLimitMargin
                : typeof rms?.net === 'number' && Number.isFinite(rms.net)
                ? rms.net
                : null;
          } catch (err: any) {
            rmsError = String(err?.message || 'Admin RMS fetch failed via Cloud NAT.').slice(0, 220);
          }

          // Dry-run 1-lot Scrip Master contract check (does NOT place a live order)
          try {
            await angelBrokerService.ensureScripMasterLoaded().catch(() => {});
            const sampleSym =
              requestedSymbol === 'BANKNIFTY'
                ? 'BANKNIFTY FUT'
                : requestedSymbol === 'SENSEX'
                ? 'SENSEX'
                : 'NIFTY FUT';
            const sampleExch = requestedSymbol === 'SENSEX' ? 'BFO' : 'NFO';
            const resolved = await angelBrokerService.resolveContractToken(
              sampleSym,
              sampleExch,
              undefined,
              { subscriberEmail: null, role: 'ADMIN' }
            );
            if (resolved && resolved.resolved && resolved.tradingsymbol) {
              oneLotReady = true;
              oneLotContract = `${resolved.tradingsymbol} (${sampleExch}, lot=${resolved.lotsize || 'std'})`;
            } else {
              oneLotError =
                resolved && !resolved.resolved
                  ? resolved.error
                  : `Could not resolve 1-lot contract for ${requestedSymbol}.`;
            }
          } catch (err: any) {
            oneLotError = String(err?.message || 'Scrip Master 1-lot check failed.').slice(0, 200);
          }
        }

        const checkedAtIst =
          new Date().toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          }) + ' IST';

        const cloudNatError = ipMatch
          ? null
          : actualIp
          ? `Outbound Cloud NAT IP mismatch: detected ${actualIp}, expected locked Static Outbound IP ${expectedIp}.`
          : `Unable to detect outbound Cloud NAT IP (expected locked Static Outbound IP ${expectedIp}).`;

        const executionMode = String(globalMode || 'PAPER').toUpperCase();
        const overallReady = Boolean(
          ipMatch &&
            sessionLive &&
            oneLotReady &&
            !rmsError &&
            masterAutoEnabled &&
            executionMode === 'LIVE'
        );

        return res.json({
          success: true,
          ready: overallReady,
          ok: Boolean(ipMatch && masterAutoEnabled && executionMode === 'LIVE'),
          isAdminDirect: true,
          routeMode: 'DIRECT_CLOUD_NAT',
          subscriberId: row?.id || adminClientId,
          subscriberName: targetName,
          email: targetEmail,
          clientId: adminClientId,
          isPinned: false,
          expectedIp,
          proxyEnabled: false,
          proxyHost: 'Google Cloud NAT (Direct)',
          proxyPort: null,
          proxyUserMasked: null,
          hasPassword: false,
          proxyIpUsed: actualIp,
          ipMatch,
          firestoreReadable: true,
          firestoreError: null,
          autoTradingEnabled: masterAutoEnabled,
          globalAutoTradingEnabled: masterAutoEnabled,
          executionMode,
          autoTradingSynced: true,
          proxyError: cloudNatError,
          sessionLive,
          rmsAvailable,
          rmsError,
          oneLotReady,
          oneLotContract,
          oneLotError,
          dryRunOnly: true,
          checkedAtIst,
        });
      }

      const subscriberRow = row!;
      const report = await testSubscriberProxyAndReadiness({
        subscriberId: subscriberRow.id,
        email: subscriberRow.email,
        clientCode: subscriberRow.client_code || null,
        fallbackAutoTradingEnabled: subscriberRow.auto_trading_enabled !== 0,
        fallbackGlobalAutoEnabled: masterAutoEnabled,
        fallbackExecutionMode: globalMode,
      });

      let sessionLive = angelBrokerService.hasVerifiedSubscriberSession(subscriberRow.email);
      let rmsAvailable: number | null = null;
      let rmsError: string | null = null;

      // Only attempt live session / RMS check through proxy if proxy IP check passed!
      if (report.ipMatch && !report.proxyError) {
        if (!sessionLive && subscriberRow.connection_status === 'CONNECTED') {
          sessionLive = await angelBrokerService
            .ensureSubscriberSessionLive(subscriberRow.email)
            .catch(() => false);
        }
        if (sessionLive) {
          try {
            const rms = await angelBrokerService.fetchRMSBalance({
              subscriberEmail: subscriberRow.email,
              role: 'SUBSCRIBER',
            });
            rmsAvailable =
              typeof rms?.availableLimitMargin === 'number' && Number.isFinite(rms.availableLimitMargin)
                ? rms.availableLimitMargin
                : typeof rms?.net === 'number' && Number.isFinite(rms.net)
                ? rms.net
                : null;
          } catch (err: any) {
            rmsError = String(err?.message || 'RMS fetch failed via proxy.').slice(0, 220);
          }
        }
      }

      // Check 1-lot Scrip Master readiness (dry-run — does NOT place a live order)
      let oneLotReady = false;
      let oneLotContract: string | null = null;
      let oneLotError: string | null = null;
      try {
        await angelBrokerService.ensureScripMasterLoaded().catch(() => {});
        const sampleSym =
          requestedSymbol === 'BANKNIFTY'
            ? 'BANKNIFTY FUT'
            : requestedSymbol === 'SENSEX'
            ? 'SENSEX'
            : 'NIFTY FUT';
        const sampleExch = requestedSymbol === 'SENSEX' ? 'BFO' : 'NFO';
        const resolved = await angelBrokerService.resolveContractToken(
          sampleSym,
          sampleExch,
          undefined,
          { subscriberEmail: null, role: 'ADMIN' }
        );
        if (resolved && resolved.resolved && resolved.tradingsymbol) {
          oneLotReady = true;
          oneLotContract = `${resolved.tradingsymbol} (${sampleExch}, lot=${resolved.lotsize || 'std'})`;
        } else {
          oneLotError =
            resolved && !resolved.resolved
              ? resolved.error
              : `Could not resolve 1-lot contract for ${requestedSymbol}.`;
        }
      } catch (err: any) {
        oneLotError = String(err?.message || 'Scrip Master 1-lot check failed.').slice(0, 200);
      }

      const overallReady = Boolean(report.ok && sessionLive && oneLotReady && !rmsError);

      return res.json({
        success: true,
        ready: overallReady,
        subscriberName: subscriberRow.full_name || subscriberRow.email,
        ...report,
        sessionLive,
        rmsAvailable,
        rmsError,
        oneLotReady,
        oneLotContract,
        oneLotError,
        dryRunOnly: true,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to run proxy & 1-lot verification check.',
      });
    }
  });

  app.patch('/api/admin/approved-emails/:id', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { mobileNumber, fullName, email, notes, status, isActive } = req.body || {};
      const record = subscriptionService.updateApprovedSubscriberByAdmin({
        actorEmail: session.email,
        id: req.params.id,
        mobileNumber,
        fullName,
        email,
        notes,
        status,
        isActive: typeof isActive === 'boolean' ? isActive : undefined,
        ipAddress: req.ip,
      });

      await subscriptionService.persistSubscriberToFirestoreStrict(record.id, session.email);

      res.json({
        success: true,
        record,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to update subscriber record.',
      });
    }
  });

  // Obsolete Admin OTP endpoint permanently disabled (410 Gone)
  app.post('/api/admin/otps/generate', (_req, res) => {
    res.status(410).json({
      success: false,
      errorCode: 'OTP_DISABLED',
      error: 'OTP generation has been removed. Approve subscriber mobile numbers directly.',
    });
  });

  app.delete('/api/admin/approved-emails/:id', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const deleted = subscriptionService.removeApprovedEmail(session.email, req.params.id, req.ip);
      if (!deleted) {
        return res.status(404).json({ success: false, error: 'Approved subscriber record not found.' });
      }
      // Immediately delete from Firestore `subscribers` and await confirmation
      await subscriptionService.deleteSubscriberRecordFromFirestoreStrict(
        req.params.id,
        session.email
      );
      res.json({
        success: true,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to remove approved subscriber.',
      });
    }
  });

  // Admin Subscription Request Review & Approval Workflow Endpoints
  app.get('/api/admin/subscription-requests', (req, res) => {
    try {
      const statusParam =
        req.query.status === 'PENDING' ||
        req.query.status === 'APPROVED' ||
        req.query.status === 'REJECTED'
          ? req.query.status
          : undefined;
      const requests = subscriptionService.listSubscriptionRequests(statusParam);
      const pendingCount = subscriptionService.listSubscriptionRequests('PENDING').length;
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.json({
        success: true,
        requests,
        pendingCount,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to load subscription requests.',
      });
    }
  });

  app.post('/api/admin/subscription-requests/:id/approve', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { planCode, startDate, notes } = req.body || {};
      const result = await subscriptionService.approveSubscriptionRequest({
        requestId: req.params.id,
        planCode,
        startDate,
        notes,
        actorEmail: session.email,
        ipAddress: req.ip,
      });
      const lookupKey =
        result.subscription?.email || result.request?.mobileNumber || result.request?.email || '';
      if (lookupKey) {
        await subscriptionService.persistSubscriberToFirestoreStrict(lookupKey, session.email);
      }
      res.json({
        success: true,
        ...result,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'APPROVAL_FAILED',
        error: err?.message || 'Failed to approve subscription request.',
      });
    }
  });

  app.post('/api/admin/subscription-requests/:id/reject', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { reason } = req.body || {};
      const request = subscriptionService.rejectSubscriptionRequest({
        requestId: req.params.id,
        reason,
        actorEmail: session.email,
        ipAddress: req.ip,
      });
      const lookupKey = request.mobileNumber || request.email || '';
      if (lookupKey) {
        await subscriptionService.persistSubscriberToFirestoreStrict(lookupKey, session.email);
      }
      res.json({
        success: true,
        request,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'REJECTION_FAILED',
        error: err?.message || 'Failed to reject subscription request.',
      });
    }
  });

  app.post('/api/admin/subscribers/:id/approve-plan', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { planCode, startDate, notes } = req.body || {};
      const result = await subscriptionService.approveSubscriberWithPlanByAdmin({
        subscriberRecordId: req.params.id,
        planCode,
        startDate,
        notes,
        actorEmail: session.email,
        ipAddress: req.ip,
      });
      await subscriptionService.persistSubscriberToFirestoreStrict(req.params.id, session.email);
      res.json({
        success: true,
        ...result,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'APPROVAL_FAILED',
        error: err?.message || 'Failed to approve subscriber with plan.',
      });
    }
  });

  app.post('/api/admin/subscriptions/assign', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { email, mobileNumber, identifier, fullName, planCode, amountPaid, transactionId, startDate, notes } =
        req.body || {};
      const subscription = await subscriptionService.assignSubscriptionManually({
        actorEmail: session.email,
        email,
        mobileNumber,
        identifier,
        fullName,
        planCode: planCode === 'QUARTERLY' ? 'QUARTERLY' : 'MONTHLY',
        amountPaid: typeof amountPaid === 'number' ? amountPaid : undefined,
        transactionId,
        startDate,
        notes,
        ipAddress: req.ip,
      });
      await subscriptionService.persistSubscriberToFirestoreStrict(
        subscription.email || subscription.mobileNumber || '',
        session.email
      );
      res.status(201).json({
        success: true,
        subscription,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to assign subscription.',
      });
    }
  });

  app.patch('/api/admin/subscriptions/:id', async (req, res) => {
    try {
      const session = (req as any).authSession;
      const { action, startDate, planCode } = req.body || {};
      const subscription = await subscriptionService.updateSubscriptionByAdmin({
        actorEmail: session.email,
        subscriptionId: req.params.id,
        action,
        startDate,
        planCode: planCode === 'QUARTERLY' || planCode === 'MONTHLY' ? planCode : undefined,
        ipAddress: req.ip,
      });
      await subscriptionService.persistSubscriberToFirestoreStrict(
        subscription.email || subscription.mobileNumber || '',
        session.email
      );
      res.json({
        success: true,
        subscription,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to update subscription.',
      });
    }
  });

  app.post('/api/admin/plans', (req, res) => {
    try {
      const session = (req as any).authSession;
      const { monthlyPrice, quarterlyPrice, monthlyDescription, quarterlyDescription } = req.body || {};
      subscriptionService.updatePlanPricing({
        actorEmail: session.email,
        monthlyPrice: Number(monthlyPrice),
        quarterlyPrice: Number(quarterlyPrice),
        monthlyDescription,
        quarterlyDescription,
        ipAddress: req.ip,
      });
      res.json({
        success: true,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update plan pricing.',
      });
    }
  });

  app.post('/api/admin/subscribers/logout', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const { email, approvedId, mobileNumber, all } = req.body || {};
      const result = all
        ? subscriptionService.forceLogoutAllSubscribers({
            actorEmail: admin.email,
            ipAddress: req.ip,
          })
        : subscriptionService.forceLogoutSubscriber({
            actorEmail: admin.email,
            targetEmail: email ? String(email) : undefined,
            approvedId: approvedId ? String(approvedId) : undefined,
            mobileNumber: mobileNumber ? String(mobileNumber) : undefined,
            ipAddress: req.ip,
          });
      if (all) {
        await subscriptionService.persistAllSubscribersToFirestoreStrict(admin.email);
      } else {
        const key = String(approvedId || email || mobileNumber || '').trim();
        if (key) {
          await subscriptionService.persistSubscriberToFirestoreStrict(key, admin.email);
        }
      }
      res.json({
        success: true,
        ...result,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to log out subscriber(s).',
      });
    }
  });

  app.post('/api/admin/invite-links', (req, res) => {
    try {
      const admin = (req as any).authSession;
      const { campaignName, targetPlan, targetMobile, welcomeNote, customCode } = req.body || {};
      const link = subscriptionService.createInviteLink({
        actorEmail: admin.email,
        campaignName,
        targetPlan,
        targetMobile,
        welcomeNote,
        customCode,
        ipAddress: req.ip,
      });
      res.status(201).json({
        success: true,
        link,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to generate subscriber link.',
      });
    }
  });

  app.patch('/api/admin/invite-links/:id', (req, res) => {
    try {
      const admin = (req as any).authSession;
      const { isActive } = req.body || {};
      const link = subscriptionService.toggleInviteLinkStatus({
        actorEmail: admin.email,
        id: req.params.id,
        isActive: Boolean(isActive),
        ipAddress: req.ip,
      });
      res.json({
        success: true,
        link,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update subscriber link.',
      });
    }
  });

  app.delete('/api/admin/invite-links/:id', (req, res) => {
    try {
      const admin = (req as any).authSession;
      const deleted = subscriptionService.deleteInviteLink(admin.email, req.params.id, req.ip);
      if (!deleted) {
        return res.status(404).json({ success: false, error: 'Subscriber link not found.' });
      }
      res.json({
        success: true,
        dashboard: subscriptionService.getAdminDashboardData(),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to delete subscriber link.',
      });
    }
  });

  app.get('/api/admin/subscriptions/export', (req, res) => {
    const csv = subscriptionService.exportSubscriptionsCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="nse-scanner-subscriptions.csv"');
    res.send(csv);
  });

  // Admin All Trading History & Filtered Export Endpoints (Strictly Admin Role Only)
  app.get('/api/admin/trades', async (req, res) => {
    try {
      const result = await tradeHistoryService.listAdminAllTradesAsync({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        subscriberId:
          typeof req.query.subscriberId === 'string' ? req.query.subscriberId : undefined,
        symbol: typeof req.query.symbol === 'string' ? req.query.symbol : undefined,
        tradeType:
          req.query.tradeType === 'BUY' || req.query.tradeType === 'SELL'
            ? req.query.tradeType
            : 'ALL',
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        pnlFilter:
          req.query.pnlFilter === 'PROFIT' ||
          req.query.pnlFilter === 'LOSS' ||
          req.query.pnlFilter === 'BREAKEVEN'
            ? req.query.pnlFilter
            : 'ALL',
      });
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to load all subscribers trading history.',
      });
    }
  });

  app.get('/api/admin/trades/export', async (req, res) => {
    try {
      const result = await tradeHistoryService.listAdminAllTradesAsync({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        subscriberId:
          typeof req.query.subscriberId === 'string' ? req.query.subscriberId : undefined,
        symbol: typeof req.query.symbol === 'string' ? req.query.symbol : undefined,
        tradeType:
          req.query.tradeType === 'BUY' || req.query.tradeType === 'SELL'
            ? req.query.tradeType
            : 'ALL',
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        pnlFilter:
          req.query.pnlFilter === 'PROFIT' ||
          req.query.pnlFilter === 'LOSS' ||
          req.query.pnlFilter === 'BREAKEVEN'
            ? req.query.pnlFilter
            : 'ALL',
      });
      const csv = tradeHistoryService.exportTradesCsv(result.trades, true);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="nse-scanner-all-trading-history.csv"'
      );
      res.send(csv);
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to export trading history.',
      });
    }
  });

  app.get('/api/admin/disclaimer', (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({
        success: true,
        ...subscriptionService.getAdminDisclaimerOverview(),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to load disclaimer overview.',
      });
    }
  });

  app.post('/api/admin/disclaimer/publish', (req, res) => {
    try {
      const admin = (req as any).authSession;
      const { version, title, sections, mandatoryCheckboxText } = req.body || {};
      const published = subscriptionService.publishDisclaimerVersion({
        actorEmail: admin.email,
        version,
        title,
        sections,
        mandatoryCheckboxText,
        ipAddress: req.ip,
      });
      res.status(201).json({
        success: true,
        disclaimer: published,
        overview: subscriptionService.getAdminDisclaimerOverview(),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to publish new disclaimer version.',
      });
    }
  });

  // Admin F&O Strategy Configuration & Subscriber Risk Monitor Endpoints (Strictly Admin Role Only)
  app.get('/api/admin/fo/overview', async (req, res) => {
    try {
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      // Reconcile TODAY'S TOTAL P&L strictly against today's dateIST (Asia/Kolkata) in canonical Firestore `trade_history`
      try {
        const todayFs = await getTodayTotalPnlIstFromFirestore();
        if (todayFs.tradeCount > 0) {
          overview.aggregate.totalNetPnl = todayFs.totalRealizedPnl;
          overview.aggregate.totalTradesToday = Math.max(
            Number(overview.aggregate.totalTradesToday || 0),
            todayFs.tradeCount
          );
        }
      } catch {
        // Non-fatal fallback to SQLite aggregate
      }
      return sendJsonWithEtag(req, res, { success: true, overview });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to load Admin F&O monitor overview.',
      });
    }
  });

  app.post('/api/admin/fo/config', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can modify live trading or critical risk settings.',
        });
      }
      const rawBody = req.body || {};
      // Strip executionMode — Trading Mode is strictly centralized in Settings
      const { executionMode: _ignoredExecMode, ...sanitizedBody } = rawBody;
      const config = foTradingEngine.updateStrategyConfig(
        {
          ...sanitizedBody,
          executionMode: tradingModeService.getFoExecutionMode(),
        },
        admin.email,
        typeof sanitizedBody.subscriberId === 'string' ? sanitizedBody.subscriberId : undefined
      );
      let tradingState: { masterAutoTrading: boolean; updatedAt: string; updatedBy: string } | null = null;
      if (!sanitizedBody.subscriberId) {
        const masterAutoFlag =
          typeof sanitizedBody.isAutoEnabled === 'boolean'
            ? Boolean(sanitizedBody.isAutoEnabled)
            : Boolean(config.isAutoEnabled);
        algoEngine.setAlgoEnabled(Boolean(masterAutoFlag && !config.emergencyStopActive));
        // Single source of truth: persist app_config/global_admin_settings.auto_trading_enabled
        // and keep mirrored app_config/trading_state.masterAutoTrading in lockstep BEFORE returning HTTP 200.
        // Never block arming ON when SmartAPI is disconnected or markets are closed.
        await systemTradingConfigService.saveAndApplyAllPersistent(
          {
            auto_trading_enabled: masterAutoFlag,
            scanner_enabled: Boolean(config.scannerEnabled),
            trailing_sl_enabled: Boolean(config.trailingSlEnabled),
            min_risk_reward_ratio: Math.max(2.0, Number(config.riskRewardRatio || 2.0)),
            max_risk_per_trade_inr: Number(config.riskAmountPerTradeInr || 1000),
            daily_max_loss_inr: Number(config.dailyLossLimitInr || 1500),
            max_trades_per_day: Number(config.maxNormalTrades || 3),
            max_open_positions: Number(config.maxOpenPositions || 2),
            max_concurrent_trades: Number(config.maxOpenPositions || 2),
            no_recovery_averaging: Boolean(config.noRecoveryAveraging),
            auto_square_off_time_ist: config.squareOffTime || '15:15',
          },
          admin.email
        );
        tradingState = await writeTradingStateToFirestore({
          masterAutoTrading: masterAutoFlag,
          updatedBy: admin.email || 'admin',
        });
        void setPersistentAutoTradeEnabled(ADMIN_PERSISTENT_SESSION_ID, masterAutoFlag);
        subscriptionService
          .syncAllSubscriberExecutionStatesToFirestore({
            globalAutoTradingEnabled: Boolean(masterAutoFlag && !config.emergencyStopActive),
            executionMode: tradingModeService.getMode(),
            actorEmail: admin.email,
          })
          .catch(() => {});
      }
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'FO_STRATEGY_CONFIG_UPDATED',
        entityType: 'FO_Strategy_Config',
        entityId: typeof sanitizedBody.subscriberId === 'string' ? sanitizedBody.subscriberId : 'GLOBAL',
        details: {
          isAutoEnabled: config.isAutoEnabled,
          scannerEnabled: config.scannerEnabled,
          executionMode: config.executionMode,
          maxNormalTrades: config.maxNormalTrades,
          riskAmountPerTradeInr: config.riskAmountPerTradeInr,
          dailyLossLimitInr: config.dailyLossLimitInr,
          maxOpenPositions: config.maxOpenPositions,
          stopLossPct: config.stopLossPct,
          targetPct: config.targetPct,
          riskRewardRatio: config.riskRewardRatio,
          noRecoveryAveraging: config.noRecoveryAveraging,
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        config,
        overview,
        tradingState,
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to update F&O strategy configuration.',
      });
    }
  });

  // ============================================================================
  // SINGLE CENTRALIZED TRADING MODE CONTROL (ADMIN SETTINGS ONLY)
  // ============================================================================
  app.get('/api/admin/trading-mode', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const forceIpProbe = String(req.query.refresh || '').trim() === '1';
      const status = await tradingModeService.getStatusFromFirestoreStrict({ forceIpProbe });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        status,
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 500;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'FIRESTORE_READ_FAILED',
        error: err?.message || 'Failed to fetch Global Trading Mode from Firestore.',
      });
    }
  });

  app.post('/api/admin/trading-mode', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Administrator authorization is required to change Trading Mode.',
        });
      }

      const rawMode = String(req.body?.tradingMode || req.body?.mode || '')
        .trim()
        .toUpperCase();
      const targetMode =
        rawMode === 'LIVE' || rawMode === 'BROKER_LIVE' || rawMode === 'LIVE_TRADING'
          ? 'LIVE'
          : rawMode === 'PAPER' || rawMode === 'PAPER_TRADING'
          ? 'PAPER'
          : null;

      if (!targetMode) {
        return res.status(400).json({
          success: false,
          error: 'Invalid Trading Mode. Must be PAPER or LIVE.',
        });
      }

      const explicitAdminConfirmation = Boolean(req.body?.explicitAdminConfirmation);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;

      const result = await tradingModeService.switchTradingMode({
        targetMode,
        actorEmail: admin.email,
        explicitAdminConfirmation,
        reason,
      });

      foTradingEngine.syncStaticIpMismatchAlert();
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'GLOBAL_TRADING_MODE_CHANGED',
        entityType: 'Global_Trading_Mode',
        entityId: 'global',
        details: {
          tradingMode: result.status.tradingMode,
          changed: result.changed,
          angelAuthenticated: result.status.liveReadiness.angelAuthenticated,
          staticIpVerified: result.status.liveReadiness.staticIpVerified,
          actualOutgoingIp: result.status.liveReadiness.actualOutgoingIp,
        },
        ipAddress: req.ip,
      });

      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        status: result.status,
        changed: result.changed,
        message: result.message,
        overview,
      });
    } catch (err: any) {
      const statusCode =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      const fallbackStatus =
        err instanceof FirestorePersistenceError
          ? null
          : await tradingModeService.getStatus({ forceIpProbe: false }).catch(() => null);
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Unable to change Global Trading Mode.',
        status: fallbackStatus,
      });
    }
  });

  // ============================================================================
  // ADMIN-ONLY DRAWDOWN TRADE SETTINGS
  // ============================================================================
  app.get('/api/admin/drawdown-trade-settings', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      await systemTradingConfigService.readLatestFromFirestoreStrict('admin-drawdown-fetch');
      const settings = drawdownTradeSettingsService.getSettings();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        settings,
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 500;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'FIRESTORE_READ_FAILED',
        error: err?.message || 'Failed to load Drawdown Trade Settings from Firestore.',
      });
    }
  });

  app.post('/api/admin/drawdown-trade-settings', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can update Drawdown Trade Settings.',
        });
      }
      const body = req.body || {};
      const isEnabledRaw =
        typeof body.is_enabled === 'boolean'
          ? body.is_enabled
          : typeof body.isEnabled === 'boolean'
          ? body.isEnabled
          : undefined;
      const tradeCountRaw =
        body.drawdown_trade_count !== undefined
          ? Number(body.drawdown_trade_count)
          : body.drawdownTradeCount !== undefined
          ? Number(body.drawdownTradeCount)
          : undefined;
      const lotSizeRaw =
        body.drawdown_lot_size !== undefined
          ? Number(body.drawdown_lot_size)
          : body.drawdownLotSize !== undefined
          ? Number(body.drawdownLotSize)
          : undefined;

      const settings = drawdownTradeSettingsService.updateSettings({
        is_enabled: isEnabledRaw,
        drawdown_trade_count: tradeCountRaw,
        drawdown_lot_size: lotSizeRaw,
        actorEmail: admin.email,
      });

      // Immediately persist Drawdown settings to Firestore `app_config` & await confirmation
      await systemTradingConfigService.saveAndApplyAllPersistent(
        {
          drawdown_mode_enabled: settings.is_enabled,
          drawdown_trade_count: settings.drawdown_trade_count,
          drawdown_lot_size: settings.drawdown_lot_size,
        },
        admin.email
      );

      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'DRAWDOWN_TRADE_SETTINGS_UPDATED',
        entityType: 'Drawdown_Trade_Settings',
        entityId: 'global',
        details: {
          is_enabled: settings.is_enabled,
          drawdown_trade_count: settings.drawdown_trade_count,
          drawdown_lot_size: settings.drawdown_lot_size,
        },
        ipAddress: req.ip,
      });

      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        settings,
        overview,
        message: settings.is_enabled
          ? `Drawdown Trade Settings active: max ${settings.drawdown_trade_count} trade${settings.drawdown_trade_count === 1 ? '' : 's'} at ${settings.drawdown_lot_size} lot${settings.drawdown_lot_size === 1 ? '' : 's'} during drawdown periods.`
          : 'Drawdown Trade Settings saved (currently paused).',
      });
    } catch (err: any) {
      const statusCode =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to update Drawdown Trade Settings.',
      });
    }
  });

  // ============================================================================
  // ADMIN GLOBAL & PER-SUBSCRIBER PROFIT LOCK-IN & TSL OVERRIDE ENDPOINTS
  // ============================================================================
  app.get('/api/admin/profit-lock/global', (req, res) => {
    const admin = (req as any).authSession;
    if (!admin || admin.role !== 'ADMIN') {
      return res.status(403).json({ success: false, error: 'Admin access required.' });
    }
    res.json({
      success: true,
      globalConfig: profitLockMtmEngine.getGlobalRules(),
    });
  });

  app.post('/api/admin/profit-lock/global', (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const body = req.body || {};
      const updated = profitLockMtmEngine.updateGlobalRules(
        {
          defaultDailyTargetAmount:
            body.defaultDailyTargetAmount !== undefined
              ? Number(body.defaultDailyTargetAmount)
              : undefined,
          defaultSlippageBuffer:
            body.defaultSlippageBuffer !== undefined
              ? Number(body.defaultSlippageBuffer)
              : undefined,
          defaultTrailingMode: body.defaultTrailingMode,
          defaultStepTriggerIncrement:
            body.defaultStepTriggerIncrement !== undefined
              ? Number(body.defaultStepTriggerIncrement)
              : undefined,
          defaultStepFloorIncrement:
            body.defaultStepFloorIncrement !== undefined
              ? Number(body.defaultStepFloorIncrement)
              : undefined,
          defaultTrailingBuffer:
            body.defaultTrailingBuffer !== undefined
              ? Number(body.defaultTrailingBuffer)
              : undefined,
        },
        admin.email || 'Admin'
      );

      subscriptionService.logAudit({
        actorEmail: admin.email || 'Admin',
        actorRole: 'ADMIN',
        action: 'ADMIN_GLOBAL_PROFIT_LOCK_RULES_UPDATED',
        entityType: 'Profit_Lock_Global_Rules',
        entityId: 'globalTradingRules',
        details: { ...updated },
        ipAddress: req.ip,
      });

      res.json({
        success: true,
        globalConfig: updated,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update global trading rules.',
      });
    }
  });

  // ============================================================================
  // CENTRALIZED ADMIN STRATEGY CONTROL PANEL (`admin_config/trading_strategy`)
  // ============================================================================
  app.get('/api/admin/trading-strategy', (req, res) => {
    const admin = (req as any).authSession;
    if (!admin || admin.role !== 'ADMIN') {
      return res.status(403).json({ success: false, error: 'Admin access required.' });
    }
    res.json({
      success: true,
      strategy: adminTradingStrategyStore.getStrategy(),
    });
  });

  app.post('/api/admin/trading-strategy', (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const body = req.body || {};
      const rawInputs =
        body.admin_inputs && typeof body.admin_inputs === 'object' ? body.admin_inputs : body;
      const rawGlobalStrategy =
        body.global_strategy && typeof body.global_strategy === 'object'
          ? body.global_strategy
          : null;
      const applied = adminTradingStrategyStore.applyStrategy(
        rawInputs,
        admin.email || 'Admin',
        typeof body.updated_at === 'string' ? body.updated_at : null,
        rawGlobalStrategy
      );

      // Propagate Target & Respective Lots Calculation + unified risk config to all engines
      const calculatedLots = applied.auto_computed.calculated_lots;
      try {
        systemTradingConfigService.syncAllEngines(
          systemTradingConfigService.getConfig(),
          admin.email || 'Admin'
        );
        const db = getDb();
        db.prepare(
          `UPDATE Daily_Trading_Sessions SET locked_lots = ?, updated_at = ?`
        ).run(calculatedLots, new Date().toISOString());
      } catch (syncErr: any) {
        console.warn('[AdminTradingStrategy] Engine lot sync warning:', syncErr?.message || syncErr);
      }

      subscriptionService.logAudit({
        actorEmail: admin.email || 'Admin',
        actorRole: 'ADMIN',
        action: 'ADMIN_TRADING_STRATEGY_UPDATED',
        entityType: 'Admin_Trading_Strategy',
        entityId: 'trading_strategy',
        details: {
          admin_inputs: applied.admin_inputs,
          auto_computed: applied.auto_computed,
          global_strategy: applied.global_strategy,
        },
        ipAddress: req.ip,
      });

      res.json({
        success: true,
        strategy: applied,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Invalid trading strategy parameters.',
      });
    }
  });

  app.get('/api/admin/profit-lock/subscriber/:subscriberId', (req, res) => {
    const admin = (req as any).authSession;
    if (!admin || admin.role !== 'ADMIN') {
      return res.status(403).json({ success: false, error: 'Admin access required.' });
    }
    const subId = String(req.params.subscriberId || '').trim();
    if (!subId) {
      return res.status(400).json({ success: false, error: 'Invalid subscriberId.' });
    }
    const userConfig = profitLockMtmEngine.getSubscriberConfig(subId);
    const globalConfig = profitLockMtmEngine.getGlobalRules();
    const effective = profitLockMtmEngine.getEffectiveParameters(subId);
    const intradayState = profitLockMtmEngine.getOrInitIntradayState(subId);
    res.json({
      success: true,
      userConfig,
      globalConfig,
      effective,
      intradayState,
    });
  });

  app.post('/api/admin/profit-lock/subscriber/:subscriberId', (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const subId = String(req.params.subscriberId || '').trim();
      if (!subId) {
        return res.status(400).json({ success: false, error: 'Invalid subscriberId.' });
      }
      const body = req.body || {};
      const saved = profitLockMtmEngine.updateSubscriberConfig({
        userId: subId,
        patch: {
          dailyTargetAmount:
            body.dailyTargetAmount !== undefined ? Number(body.dailyTargetAmount) : undefined,
          slippageBuffer:
            body.slippageBuffer !== undefined ? Number(body.slippageBuffer) : undefined,
          trailingMode: body.trailingMode,
          stepTriggerIncrement:
            body.stepTriggerIncrement !== undefined ? Number(body.stepTriggerIncrement) : undefined,
          stepFloorIncrement:
            body.stepFloorIncrement !== undefined ? Number(body.stepFloorIncrement) : undefined,
          trailingBuffer:
            body.trailingBuffer !== undefined ? Number(body.trailingBuffer) : undefined,
          adminEnforcedTarget:
            body.adminEnforcedTarget !== undefined ? Boolean(body.adminEnforcedTarget) : undefined,
          adminOverrideTargetAmount:
            body.adminOverrideTargetAmount === null
              ? null
              : body.adminOverrideTargetAmount !== undefined
              ? Number(body.adminOverrideTargetAmount)
              : undefined,
        },
        actorRole: 'ADMIN',
        actorEmail: admin.email || 'Admin',
      });

      const effective = profitLockMtmEngine.getEffectiveParameters(subId);
      try {
        foTradingEngine.updateDailyProfitTarget({
          targetInr: effective.effectiveDailyTarget,
          scope: 'SUBSCRIBER',
          subscriberId: subId,
          changedByRole: 'ADMIN',
          changedByIdentifier: admin.email || 'Admin',
        });
      } catch {
        // Non-fatal legacy sync
      }

      subscriptionService.logAudit({
        actorEmail: admin.email || 'Admin',
        actorRole: 'ADMIN',
        action: 'ADMIN_SUBSCRIBER_PROFIT_LOCK_OVERRIDDEN',
        entityType: 'Subscriber_Profit_Lock_Config',
        entityId: subId,
        details: { saved, effective },
        ipAddress: req.ip,
      });

      res.json({
        success: true,
        userConfig: saved,
        globalConfig: profitLockMtmEngine.getGlobalRules(),
        effective,
        intradayState: profitLockMtmEngine.getOrInitIntradayState(subId),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update subscriber Profit Lock override.',
      });
    }
  });

  // Admin Daily Profit Target Limit Update (Global default applied to all subscribers OR specific subscriber account)
  app.post('/api/admin/fo/daily-profit-target', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can update daily target limits.',
        });
      }
      const body = req.body || {};
      const targetInr = Number(body.dailyTargetAmount ?? body.dailyProfitTargetInr);
      const subscriberId =
        typeof body.subscriberId === 'string' && body.subscriberId.trim()
          ? body.subscriberId.trim()
          : null;
      const scope: 'GLOBAL' | 'SUBSCRIBER' = subscriberId ? 'SUBSCRIBER' : 'GLOBAL';
      const applyToAllSubscribers = body.applyToAllSubscribers !== false;
      const trailingMode =
        body.trailingMode === 'FIXED_BUFFER' || body.profitTrailMode === 'FIXED_BUFFER'
          ? 'FIXED_BUFFER'
          : body.trailingMode === 'STEP_TRAIL' || body.profitTrailMode === 'STEP_TRAIL'
          ? 'STEP_TRAIL'
          : undefined;
      const adminTargetEnforced =
        body.adminTargetEnforced !== undefined ? Boolean(body.adminTargetEnforced) : undefined;

      const result = foTradingEngine.updateDailyProfitTarget({
        targetInr,
        scope,
        subscriberId,
        applyToAllSubscribers,
        changedByRole: 'ADMIN',
        changedByIdentifier: admin.email || 'Admin',
        trailingMode,
        trailStepTriggerInr:
          body.trailStepTriggerInr !== undefined ? Number(body.trailStepTriggerInr) : undefined,
        trailStepRaiseInr:
          body.trailStepRaiseInr !== undefined ? Number(body.trailStepRaiseInr) : undefined,
        trailingBufferInr:
          body.trailingBufferInr !== undefined ? Number(body.trailingBufferInr) : undefined,
        slippageBufferInr:
          body.slippageBufferInr !== undefined ? Number(body.slippageBufferInr) : undefined,
        adminTargetEnforced,
      });

      // When Admin updates the Global Daily Target & TSL rule, propagate across all engines and persist to Firestore
      if (scope === 'GLOBAL') {
        try {
          await systemTradingConfigService.saveAndApplyAllPersistent(
            {
              daily_profit_target_inr: result.dailyProfitTargetInr,
              profit_trail_mode: result.profitLockConfig.trailingMode,
              trail_step_trigger_inr: result.profitLockConfig.trailStepTriggerInr,
              trail_step_raise_inr: result.profitLockConfig.trailStepRaiseInr,
              trailing_buffer_inr: result.profitLockConfig.trailingBufferInr,
              slippage_buffer_inr: result.profitLockConfig.slippageBufferInr,
              admin_target_enforced: Boolean(result.profitLockConfig.adminEnforced),
            },
            admin.email || 'Admin'
          );
        } catch {
          // Ensure local engines stay synced even if Firestore network call has a transient error
          systemTradingConfigService.saveAndApplyAll(
            {
              daily_profit_target_inr: result.dailyProfitTargetInr,
              profit_trail_mode: result.profitLockConfig.trailingMode,
              trail_step_trigger_inr: result.profitLockConfig.trailStepTriggerInr,
              trail_step_raise_inr: result.profitLockConfig.trailStepRaiseInr,
              trailing_buffer_inr: result.profitLockConfig.trailingBufferInr,
              slippage_buffer_inr: result.profitLockConfig.slippageBufferInr,
              admin_target_enforced: Boolean(result.profitLockConfig.adminEnforced),
            },
            admin.email || 'Admin'
          );
        }
      }

      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'ADMIN_DAILY_PROFIT_TARGET_UPDATED',
        entityType: 'Daily_Profit_Target',
        entityId: subscriberId || 'GLOBAL',
        details: {
          scope,
          previousTargetInr: result.previousTargetInr,
          updatedTargetInr: result.dailyProfitTargetInr,
          profitLockConfig: result.profitLockConfig,
          applyToAllSubscribers,
          affectedSubscribers: result.affectedSubscribers,
        },
        ipAddress: req.ip,
      });

      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.json({
        success: true,
        dailyProfitTargetInr: result.dailyProfitTargetInr,
        dailyTargetAmount: result.dailyProfitTargetInr,
        profitLockConfig: result.profitLockConfig,
        previousTargetInr: result.previousTargetInr,
        affectedSubscribers: result.affectedSubscribers,
        historyEntry: result.historyEntry,
        history: foTradingEngine.getDailyProfitTargetHistory(30),
        overview,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        success: false,
        error: err?.message || 'Failed to update Daily Target Limit.',
      });
    }
  });

  // Admin Emergency STOP ALL TRADING: Halts Auto-Trading + Scanner & Squares-Off All Open Intraday Positions
  app.post('/api/admin/fo/emergency-stop', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can trigger Emergency STOP ALL TRADING.',
        });
      }
      const result = await foTradingEngine.triggerEmergencyStopAll(admin.email);
      algoEngine.setAlgoEnabled(false);
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'EMERGENCY_STOP_ALL_TRADING',
        entityType: 'FO_Strategy_Config',
        entityId: 'GLOBAL',
        details: {
          closedPositionsCount: result.closedPositionsCount,
          cancelledPendingCount: result.cancelledPendingCount,
          stoppedAt: result.stoppedAt,
        },
        ipAddress: req.ip,
      });
      marketEngine.invalidateCache();
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.json({
        success: true,
        result,
        overview,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Emergency stop execution failed.',
      });
    }
  });

  // Admin Clear Emergency Stop Lock (keeps Auto Trading OFF until Admin explicitly re-enables)
  app.post('/api/admin/fo/resume-after-stop', (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can clear Emergency Stop.',
        });
      }
      const config = foTradingEngine.clearEmergencyStop(admin.email);
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'EMERGENCY_STOP_CLEARED',
        entityType: 'FO_Strategy_Config',
        entityId: 'GLOBAL',
        details: { clearedBy: admin.email },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.json({
        success: true,
        config,
        overview,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to clear Emergency Stop.',
      });
    }
  });

  // Admin Mandatory Pre-Live Verification Suite (Section 10)
  app.post('/api/admin/fo/run-verification-suite', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can run the pre-live verification suite.',
        });
      }
      const preLiveTesting = await foTradingEngine.runMandatoryVerificationSuite(admin.email);
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'PRELIVE_VERIFICATION_SUITE_RUN',
        entityType: 'FO_PreLive_Testing_Status',
        entityId: 'GLOBAL',
        details: {
          allPassed: preLiveTesting.allPassed,
          passedChecks: preLiveTesting.checks.filter((c) => c.passed).map((c) => c.key),
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.json({
        success: true,
        preLiveTesting,
        overview,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to execute pre-live verification suite.',
      });
    }
  });

  // Admin Angel One Static Outbound IP Verification & Connectivity Status
  app.get('/api/admin/angel/connectivity-status', (req, res) => {
    const admin = (req as any).authSession;
    if (!admin || admin.role !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Only authorized Admin users can inspect Angel One API connectivity status.',
      });
    }
    foTradingEngine.syncStaticIpMismatchAlert();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      connectivity: angelBrokerService.getConnectivityStatus(),
    });
  });

  app.post('/api/admin/angel/verify-static-ip', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can run Static IP verification.',
        });
      }
      const connectivity = await angelBrokerService.verifyStaticOutboundIp(true);
      foTradingEngine.syncStaticIpMismatchAlert();
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'ANGEL_STATIC_IP_VERIFIED',
        entityType: 'Angel_Static_IP',
        entityId: connectivity.registeredStaticIp,
        details: {
          registeredStaticIp: connectivity.registeredStaticIp,
          actualOutgoingIp: connectivity.actualOutgoingIp,
          staticIpVerificationStatus: connectivity.staticIpVerificationStatus,
          natGatewayStatus: connectivity.natGatewayStatus,
          liveOrdersBlocked: connectivity.liveOrdersBlocked,
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        connectivity,
        overview,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to verify outbound Static IP.',
      });
    }
  });

  app.post('/api/admin/angel/static-ip-config', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can update Registered Static IPs.',
        });
      }
      const {
        reservedStaticIp,
        approvedIps,
        primaryIp,
        secondaryIp,
        useCurrentOutgoingIp,
        clearFixedIps,
        explicitAdminAuthorization,
      } = req.body || {};
      if (Boolean(useCurrentOutgoingIp)) {
        return res.status(400).json({
          success: false,
          error:
            'Automatic dynamic IP syncing is permanently disabled. Use Static Outbound IP Management in Admin Console to manually enter and verify your reserved Google Cloud Static IPv4.',
        });
      }
      const connectivity = await angelBrokerService.updateRegisteredStaticIps({
        reservedStaticIp: typeof reservedStaticIp === 'string' ? reservedStaticIp : undefined,
        approvedIps: Array.isArray(approvedIps) ? approvedIps : undefined,
        primaryIp: typeof primaryIp === 'string' ? primaryIp : undefined,
        secondaryIp: typeof secondaryIp === 'string' ? secondaryIp : undefined,
        useCurrentOutgoingIp: false,
        clearFixedIps: Boolean(clearFixedIps),
        explicitAdminAuthorization: Boolean(explicitAdminAuthorization),
        actorEmail: admin.email,
      });
      foTradingEngine.syncStaticIpMismatchAlert();

      const brokerStatusSnap = angelBrokerService.getStatus();
      const nowIso = new Date().toISOString();
      await mergeAdminConsoleStateInFirestore(
        {
          brokerVault: {
            clientId: String(brokerStatusSnap.clientCode || '').trim().toUpperCase(),
            apiKeyEnc: null,
            mpinEnc: null,
            totpSecretEnc: null,
            verifiedStaticIpv4: String(
              connectivity.reservedStaticIp || connectivity.registeredStaticIp || ''
            ).trim(),
            staticIpVerified: connectivity.staticIpVerificationStatus === 'VERIFIED',
            verifiedAt:
              connectivity.lastSuccessfulIpVerificationAt ||
              connectivity.lastIpVerificationAt ||
              null,
            isConnected: Boolean(brokerStatusSnap.isConnected),
            accountName: brokerStatusSnap.accountName || null,
            lastConnectedAt: brokerStatusSnap.lastLoginTime || null,
            updatedBy: admin.email,
            updatedAt: nowIso,
          },
        },
        admin.email
      );

      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'ANGEL_STATIC_IP_CONFIG_UPDATED',
        entityType: 'Angel_Static_IP_Config',
        entityId: connectivity.reservedStaticIp || connectivity.registeredStaticIp || 'unconfigured',
        details: {
          reservedStaticIp: connectivity.reservedStaticIp,
          approvedOutboundIps: connectivity.approvedOutboundIps,
          actualOutgoingIp: connectivity.actualOutgoingIp,
          staticIpVerificationStatus: connectivity.staticIpVerificationStatus,
          liveOrdersBlocked: connectivity.liveOrdersBlocked,
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        connectivity,
        overview,
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error: err?.message || 'Failed to update Registered Static IP configuration.',
      });
    }
  });

  app.get('/api/admin/angel/deployment-report', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can access the Static IP Deployment Report.',
        });
      }
      const shouldRefresh = String(req.query.refresh || '').trim() === '1';
      if (shouldRefresh) {
        await angelBrokerService.verifyStaticOutboundIp(true);
        await angelBrokerService.verifyAngelNetworkReachability();
      }
      foTradingEngine.syncStaticIpMismatchAlert();
      const connectivity = angelBrokerService.getConnectivityStatus();
      const report = angelBrokerService.getDeploymentVerificationReport();
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        report,
        connectivity,
        overview,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to generate Static IP Deployment Report.',
      });
    }
  });

  app.get('/api/admin/angel/ip-audit-log', (req, res) => {
    const admin = (req as any).authSession;
    if (!admin || admin.role !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Only authorized Admin users can view the IP verification audit log.',
      });
    }
    const limit = Math.max(5, Math.min(100, Number(req.query.limit || 25) || 25));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      approvedOutboundIps: angelBrokerService.getApprovedOutboundIps(),
      connectivity: angelBrokerService.getConnectivityStatus(),
      auditLog: angelBrokerService.getRecentIpVerificationAuditLog(limit),
      ipHistory: angelBrokerService.getOutboundIpHistory(limit),
      apiErrorLogs: angelBrokerService.getRecentApiErrorLogs(limit),
    });
  });

  // ============================================================================
  // ADMIN CONSOLE: MANUAL STATIC OUTBOUND IP MANAGEMENT (SUPER ADMIN RBAC)
  // ============================================================================

  app.get('/api/admin/static-ip/overview', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized administrators can view Static Outbound IP Management.',
        });
      }
      const forceProbe = String(req.query.refresh || '').trim() === '1';
      const overview = await gcpStaticIpService.getOverview({
        actorEmail: admin.email,
        forceProbe,
      });
      foTradingEngine.syncStaticIpMismatchAlert();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        overview,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load Static Outbound IP overview.',
      });
    }
  });

  app.post('/api/admin/static-ip/test-connection', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized administrators can run Static IP connection tests.',
        });
      }
      const isSuperAdmin = gcpStaticIpService.isSuperAdminEmail(admin.email);
      const overview = await gcpStaticIpService.testConnection({
        email: admin.email,
        isSuperAdmin,
      });
      foTradingEngine.syncStaticIpMismatchAlert();
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'STATIC_IP_TEST_CONNECTION',
        entityType: 'Static_Outbound_IP',
        entityId: overview.currentStaticIp || 'unconfigured',
        details: {
          currentStaticIp: overview.currentStaticIp,
          actualOutgoingIp: overview.actualOutgoingIp,
          ipConfigStatus: overview.ipConfigStatus,
          cloudNatStatus: overview.cloudNatStatus.cloudNatStatusLabel,
          angelApiStatus: overview.angelApiStatusLabel,
        },
        ipAddress: req.ip,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        overview,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Static IP connection test failed.',
      });
    }
  });

  app.post('/api/admin/static-ip/update', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Administrator authentication is required.',
        });
      }
      if (!gcpStaticIpService.isSuperAdminEmail(admin.email)) {
        subscriptionService.logAudit({
          actorEmail: admin.email,
          actorRole: 'ADMIN',
          action: 'STATIC_IP_UPDATE_DENIED_NOT_SUPER_ADMIN',
          entityType: 'Static_Outbound_IP',
          entityId: 'unauthorized',
          details: { attemptedIp: String(req.body?.newStaticIp || '').slice(0, 64) },
          ipAddress: req.ip,
        });
        return res.status(403).json({
          success: false,
          error: 'Only a Super Admin is authorized to update or replace the Static Outbound IP.',
        });
      }

      const { newStaticIp, reason, explicitSuperAdminConfirmation } = req.body || {};
      const result = await gcpStaticIpService.updateStaticIp({
        newStaticIp: typeof newStaticIp === 'string' ? newStaticIp : '',
        reason: typeof reason === 'string' ? reason : undefined,
        actorEmail: admin.email,
        explicitSuperAdminConfirmation: Boolean(explicitSuperAdminConfirmation),
      });

      foTradingEngine.syncStaticIpMismatchAlert();
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: result.success ? 'SUPER_ADMIN_STATIC_IP_UPDATED' : 'SUPER_ADMIN_STATIC_IP_UPDATE_ROLLED_BACK',
        entityType: 'Static_Outbound_IP',
        entityId: result.activeStaticIp || 'unconfigured',
        details: {
          status: result.status,
          rolledBack: result.rolledBack,
          previousStaticIp: result.previousStaticIp,
          activeStaticIp: result.activeStaticIp,
          measuredOutgoingIp: result.measuredOutgoingIp,
          gcpInfraSynced: result.gcpInfraSynced,
        },
        ipAddress: req.ip,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.status(result.success ? 200 : 422).json(result);
    } catch (err: any) {
      res.status(400).json({
        success: false,
        status: 'FAILED',
        error: err?.message || 'Unable to update Static Outbound IP.',
      });
    }
  });

  app.post('/api/admin/static-ip/rollback', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Administrator authentication is required.',
        });
      }
      if (!gcpStaticIpService.isSuperAdminEmail(admin.email)) {
        return res.status(403).json({
          success: false,
          error: 'Only a Super Admin is authorized to roll back the Static Outbound IP.',
        });
      }

      const { reason, explicitSuperAdminConfirmation } = req.body || {};
      const result = await gcpStaticIpService.rollbackStaticIp({
        actorEmail: admin.email,
        explicitSuperAdminConfirmation: Boolean(explicitSuperAdminConfirmation),
        reason: typeof reason === 'string' ? reason : undefined,
      });

      foTradingEngine.syncStaticIpMismatchAlert();
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'SUPER_ADMIN_STATIC_IP_ROLLBACK',
        entityType: 'Static_Outbound_IP',
        entityId: result.activeStaticIp || 'unconfigured',
        details: {
          status: result.status,
          previousStaticIp: result.previousStaticIp,
          activeStaticIp: result.activeStaticIp,
          measuredOutgoingIp: result.measuredOutgoingIp,
          gcpInfraSynced: result.gcpInfraSynced,
        },
        ipAddress: req.ip,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.status(result.success ? 200 : 422).json(result);
    } catch (err: any) {
      res.status(400).json({
        success: false,
        status: 'FAILED',
        error: err?.message || 'Unable to roll back Static Outbound IP.',
      });
    }
  });

  app.post('/api/admin/angel/auto-recover', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can run SmartAPI automatic recovery.',
        });
      }
      const connectivity = await angelBrokerService.recoverSmartApiConnectivity('MANUAL_ADMIN_RECOVERY', {
        actorEmail: admin.email,
      });
      foTradingEngine.syncStaticIpMismatchAlert();
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'ANGEL_SMARTAPI_AUTO_RECOVERY',
        entityType: 'Angel_Connectivity',
        entityId: connectivity.actualOutgoingIp || 'dynamic',
        details: {
          actualOutgoingIp: connectivity.actualOutgoingIp,
          previousOutgoingIp: connectivity.previousOutgoingIp,
          autoReconnectStatus: connectivity.autoReconnectStatus,
          apiConnectionStatus: connectivity.apiConnectionStatus,
          detail: connectivity.lastAutoReconnectDetail,
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        connectivity,
        overview,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to run SmartAPI auto-recovery.',
      });
    }
  });

  // Manual "Test & Reconnect SmartAPI" action over direct Mumbai Cloud NAT (15s timeout, max 1 fast retry + ipify check)
  app.post('/api/admin/angel/test-reconnect', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const result = await Promise.race([
        angelBrokerService.testAndReconnectAdminSession(),
        new Promise<{
          success: boolean;
          message: string;
          connectivity: ReturnType<typeof angelBrokerService.getConnectivityStatus>;
        }>((resolve) =>
          setTimeout(() => {
            const currentConn = angelBrokerService.getConnectivityStatus();
            const egressIp = currentConn.lastIpifyEgressIp || currentConn.actualOutgoingIp || 'UNKNOWN';
            const route = currentConn.lastRoute || 'DIRECT_NAT';
            const msg = `Angel One SmartAPI login handshake timed out after 15s (max 1 retry) [route=${route}, egressIp=${egressIp}].`;
            console.error(
              `[ANGEL_SMARTAPI][TEST_RECONNECT_TIMEOUT] stage=TIMEOUT route=${route} egressIp=${egressIp} code=LOGIN_TIMEOUT_15S detail=${msg}`
            );
            resolve({
              success: false,
              message: msg,
              connectivity: {
                ...currentConn,
                apiConnectionStatus: 'DISCONNECTED',
                lastAuthErrorCode: 'LOGIN_TIMEOUT_15S',
                lastAuthHttpStatus: null,
                lastRoute: route,
                lastAuthError: msg,
                lastLoginAttemptAt: new Date().toISOString(),
              },
            });
          }, 38000)
        ),
      ]);
      subscriptionService.logAudit({
        actorEmail: admin?.email || 'admin',
        actorRole: 'ADMIN',
        action: 'ANGEL_SMARTAPI_TEST_RECONNECT',
        entityType: 'Angel_Connectivity',
        entityId: result.connectivity.brokerClientCode || 'admin',
        details: {
          success: result.success,
          errorCode: result.connectivity.lastAuthErrorCode || null,
          httpStatus: result.connectivity.lastAuthHttpStatus ?? null,
          route: result.connectivity.lastRoute || 'DIRECT_NAT',
          egressIp: result.connectivity.lastIpifyEgressIp || result.connectivity.actualOutgoingIp || null,
          message: result.message,
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        success: result.success,
        message: result.message,
        connectivity: result.connectivity,
        overview,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        message: err?.message || 'SmartAPI test & reconnect failed.',
        connectivity: angelBrokerService.getConnectivityStatus(),
      });
    }
  });

  app.post('/api/admin/angel/approve-dynamic-ip', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can approve a new outbound IP.',
        });
      }
      const connectivity = await angelBrokerService.approveDynamicOutboundIp({
        actorEmail: admin.email,
      });
      foTradingEngine.syncStaticIpMismatchAlert();
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'ANGEL_DYNAMIC_IP_APPROVED',
        entityType: 'Angel_Outbound_IP_History',
        entityId: connectivity.actualOutgoingIp || 'dynamic',
        details: {
          actualOutgoingIp: connectivity.actualOutgoingIp,
          previousOutgoingIp: connectivity.previousOutgoingIp,
          autoReconnectStatus: connectivity.autoReconnectStatus,
          staticIpVerificationStatus: connectivity.staticIpVerificationStatus,
          liveOrdersBlocked: connectivity.liveOrdersBlocked,
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        connectivity,
        overview,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Unable to approve new outbound IP.',
      });
    }
  });

  app.post('/api/admin/angel/static-proxy', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Only authorized Admin users can configure a Static Egress Proxy.',
        });
      }
      const { proxyUrl, clearProxy } = req.body || {};
      const connectivity = await angelBrokerService.updateStaticProxyConfig({
        proxyUrl: typeof proxyUrl === 'string' ? proxyUrl : undefined,
        clearProxy: Boolean(clearProxy),
        actorEmail: admin.email,
      });
      foTradingEngine.syncStaticIpMismatchAlert();
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: clearProxy ? 'ANGEL_STATIC_PROXY_CLEARED' : 'ANGEL_STATIC_PROXY_LOCKED',
        entityType: 'Angel_Static_IP_Config',
        entityId: connectivity.actualOutgoingIp || connectivity.registeredStaticIp || 'global',
        details: {
          staticProxyConfigured: connectivity.staticProxyConfigured,
          staticProxyMasked: connectivity.staticProxyMasked,
          actualOutgoingIp: connectivity.actualOutgoingIp,
          natGatewayStatus: connectivity.natGatewayStatus,
        },
        ipAddress: req.ip,
      });
      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        connectivity,
        overview,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to configure Static Egress Proxy.',
      });
    }
  });

  app.post('/api/admin/fo/subscriber-action', async (req, res) => {
    try {
      const { action, subscriberId, alertId, nextTradingDate } = req.body || {};
      if (action === 'FORCE_SQUARE_OFF' || action === 'VERIFY_BROKER') {
        if (!subscriberId) {
          return res.status(400).json({ success: false, error: 'subscriberId is required.' });
        }
        await foTradingEngine.verifySquareOffWithBroker(String(subscriberId));
      } else if (action === 'UNLOCK_DAY') {
        if (!subscriberId) {
          return res.status(400).json({ success: false, error: 'subscriberId is required.' });
        }
        foTradingEngine.unlockOrResetSubscriberDay(String(subscriberId));
      } else if (action === 'RESET_NEXT_DAY') {
        if (!subscriberId) {
          return res.status(400).json({ success: false, error: 'subscriberId is required.' });
        }
        await foTradingEngine.resetTradingRulesForNextDay(
          String(subscriberId),
          typeof nextTradingDate === 'string' ? nextTradingDate : undefined
        );
      } else if (action === 'RESOLVE_ALERT') {
        if (!alertId) {
          return res.status(400).json({ success: false, error: 'alertId is required.' });
        }
        foTradingEngine.resolveAlert(String(alertId));
      } else {
        return res.status(400).json({ success: false, error: 'Unsupported F&O admin action.' });
      }

      const state = marketEngine.refreshMarketData(false);
      const overview = foTradingEngine.getAdminMonitorOverview(state);
      res.json({
        success: true,
        overview,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to execute F&O subscriber action.',
      });
    }
  });

  // Admin Live Market API Health Inspection & Failure Protection Verification
  app.post('/api/admin/fo/api-health', (req, res) => {
    try {
      const admin = (req as any).authSession;
      const { simulateOffline, reason } = req.body || {};
      if (typeof simulateOffline === 'boolean') {
        const offlineReason = simulateOffline
          ? String(reason || 'Live market API connection failed (simulated)')
          : undefined;
        liveMarketFetcher.setSimulatedApiFailure(simulateOffline, offlineReason);
        if (simulateOffline) {
          foTradingEngine.protectOpenPositionsOnApiFailure(
            offlineReason || 'Live market API connection failed'
          );
        }
        subscriptionService.logAudit({
          actorEmail: admin.email,
          actorRole: 'ADMIN',
          action: simulateOffline ? 'MARKET_API_FAILURE_TRIGGERED' : 'MARKET_API_RESTORED',
          entityType: 'Market_API_Health',
          details: { simulateOffline, reason: reason || null },
          ipAddress: req.ip,
        });
      }
      marketEngine.invalidateCache();
      const state = marketEngine.refreshMarketData(false);
      res.json({
        success: true,
        apiHealth: foTradingEngine.getApiHealthStatus(),
        overview: foTradingEngine.getAdminMonitorOverview(state),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update API health status.',
      });
    }
  });

  // Admin All-Subscribers Daily Performance Report & Export
  app.get('/api/admin/performance/daily-report', (req, res) => {
    try {
      const session = (req as any).authSession;
      const periodRaw = String(req.query.period || 'ALL').toUpperCase();
      const period =
        periodRaw === 'DAILY' || periodRaw === 'WEEKLY' || periodRaw === 'MONTHLY' || periodRaw === 'ALL'
          ? periodRaw
          : 'ALL';
      const date = typeof req.query.date === 'string' && req.query.date.trim() ? req.query.date.trim() : undefined;
      const dateFrom =
        typeof req.query.dateFrom === 'string' && req.query.dateFrom.trim()
          ? req.query.dateFrom.trim()
          : undefined;
      const dateTo =
        typeof req.query.dateTo === 'string' && req.query.dateTo.trim()
          ? req.query.dateTo.trim()
          : undefined;
      const subscriberId =
        typeof req.query.subscriberId === 'string' && req.query.subscriberId.trim()
          ? req.query.subscriberId.trim()
          : undefined;

      const report = tradeHistoryService.getPerformanceDashboardData({
        session,
        period,
        date,
        dateFrom,
        dateTo,
        subscriberId,
        includeArchived: true,
      });
      const state = marketEngine.refreshMarketData(false);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.json({
        success: true,
        ...report,
        apiHealth: foTradingEngine.getApiHealthStatus(),
        top2HighVolumeSignals: foTradingEngine.getTop2HighVolumeSignals(state),
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to load admin daily performance report.',
      });
    }
  });

  app.get('/api/admin/performance/export', (req, res) => {
    try {
      const session = (req as any).authSession;
      const periodRaw = String(req.query.period || 'ALL').toUpperCase();
      const period =
        periodRaw === 'DAILY' || periodRaw === 'WEEKLY' || periodRaw === 'MONTHLY' || periodRaw === 'ALL'
          ? periodRaw
          : 'ALL';
      const date = typeof req.query.date === 'string' && req.query.date.trim() ? req.query.date.trim() : undefined;
      const dateFrom =
        typeof req.query.dateFrom === 'string' && req.query.dateFrom.trim()
          ? req.query.dateFrom.trim()
          : undefined;
      const dateTo =
        typeof req.query.dateTo === 'string' && req.query.dateTo.trim()
          ? req.query.dateTo.trim()
          : undefined;
      const subscriberId =
        typeof req.query.subscriberId === 'string' && req.query.subscriberId.trim()
          ? req.query.subscriberId.trim()
          : undefined;

      const report = tradeHistoryService.getPerformanceDashboardData({
        session,
        period,
        date,
        dateFrom,
        dateTo,
        subscriberId,
        includeArchived: true,
      });
      const csv = tradeHistoryService.exportDailyRecordsCsv(report.records, true);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="profit-bull-admin-daily-report-${report.selectedDate || 'all'}.csv"`
      );
      res.send(csv);
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to export admin daily report.',
      });
    }
  });

  // ============================================================================
  // Admin Console BSE SENSEX Options Controls & Audit Logs (/api/admin/sensex/*)
  // ============================================================================
  app.get('/api/admin/sensex/config', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const actor = buildSensexActor(admin);
      const dashboard = await sensexOptionsEngine.getDashboardData(actor);
      const auditLogs = sensexOptionsEngine.getAuditLogs(50);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        config: dashboard.config,
        dashboard,
        auditLogs,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load SENSEX admin settings.',
      });
    }
  });

  // ============================================================================
  // Admin Console TradingView Webhook — Jay-Ganesh Multisignal V3 (BSE:SENSEX)
  // ============================================================================
  app.get('/api/admin/tradingview/status', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const [config, logs, configuredSecret] = await Promise.all([
        getTradingViewWebhookConfig(),
        getRecentWebhookLogs(20),
        resolveConfiguredTradingViewSecret(),
      ]);
      const baseUrl = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
      const inferredProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
        .split(',')[0]
        .trim();
      const inferredHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
      const resolvedBase = baseUrl || (inferredHost ? `${inferredProto}://${inferredHost}` : '');
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        liveExecutionEnabled: config.liveExecutionEnabled,
        secretConfigured: Boolean(configuredSecret),
        firestoreSynced: config.firestoreSynced,
        lastFirestoreError: config.lastFirestoreError || null,
        lockedLots: adminTradingStrategyStore.getCalculatedLots(),
        updatedAt: config.updatedAt,
        webhookUrl: `${resolvedBase}/api/webhooks/tradingview`,
        chartUrl: TRADINGVIEW_CHART_URL,
        logs,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load TradingView webhook status.',
      });
    }
  });

  // Admin-only dry-run webhook test: sends a real HTTP POST (text/plain, test: true) to /api/webhooks/tradingview
  // using the server-side TV_WEBHOOK_SECRET without exposing the secret to the browser.
  app.post('/api/admin/tradingview/send-test', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }

      const configuredSecret = await resolveConfiguredTradingViewSecret();
      const target = String(req.body?.symbol || 'SENSEX').toUpperCase().trim();
      const isMcx = target.includes('NATURALGAS') || target.includes('NATGAS');
      const isBankNifty = target.includes('BANKNIFTY');
      const isNifty = !isBankNifty && target.includes('NIFTY');
      const testSymbol = isMcx
        ? 'NATURALGAS1!'
        : isBankNifty
        ? 'BANKNIFTY'
        : isNifty
        ? 'NIFTY'
        : 'SENSEX';
      const testExchange = isMcx ? 'MCX' : isBankNifty || isNifty ? 'NFO' : 'BFO';
      const testPayload = JSON.stringify({
        secret: configuredSecret || '',
        symbol: testSymbol,
        exchange: testExchange,
        action: 'BUY_CE',
        strategy: 'Jay-Ganesh V3',
        message: 'Test Webhook Ping · खरीद लो (Dry-Run)',
        test: true,
        dryRun: true,
      });

      // Execute the dry-run pipeline directly so the Admin UI receives the actual
      // awaited `firestoreWritten`, `firestoreError`, and `log` fields (while keeping
      // POST /api/webhooks/tradingview strictly <100ms fast-ACK for TradingView).
      const result = await handleIncomingTradingViewWebhook({
        rawInput: testPayload,
        contentType: 'text/plain; charset=utf-8',
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.status(result.httpStatus).json({
        ...result.response,
        secretConfigured: Boolean(configuredSecret),
        roundTripHttpStatus: result.httpStatus,
      });
    } catch (err) {
      const errorMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'code' in err
            ? String((err as any).code)
            : String(err);
      console.error('[Webhook Firestore Write Error]', {
        context: 'ADMIN_SEND_TEST',
        errorMessage,
        rawError: err,
      });
      return res.status(500).json({
        success: false,
        firestoreWritten: false,
        firestoreError: errorMessage || 'Failed to send test webhook.',
        error: errorMessage || 'Failed to send test webhook.',
      });
    }
  });

  // PART B: Non-PII Engine-by-Engine Performance History (used by both Main Page & Admin Page)
  app.get('/api/performance/engines', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const summary = getEnginePerformanceSummary({ applyAutoPause: true });
      const riskConfig = getGlobalRiskProtectionConfig();
      return res.json({
        success: true,
        ...summary,
        riskConfig,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to compute engine performance history.',
      });
    }
  });

  // Admin-only Broker-Side Stop-Loss & Trailing SL Audit Status
  app.get('/api/admin/broker-sl/status', requireAdmin, async (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const summary = await getAllActiveTradesSlSummary();
      return res.json({
        success: true,
        ...summary,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load broker Stop-Loss status.',
      });
    }
  });

  // PART A & PART D: Admin-only Global Risk Protection & Auto-Pause Settings
  app.get('/api/admin/risk-protection', requireAdmin, (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        success: true,
        config: getGlobalRiskProtectionConfig(),
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load risk protection config.',
      });
    }
  });

  app.post('/api/admin/risk-protection', requireAdmin, (req, res) => {
    try {
      const admin = (req as any).authSession;
      const patch = req.body && typeof req.body === 'object' ? req.body : {};
      const updated = updateGlobalRiskProtectionConfig(patch, admin?.email || 'admin');
      const summary = getEnginePerformanceSummary({ applyAutoPause: updated.autoPauseWeakEngines });
      return res.json({
        success: true,
        config: updated,
        summary,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to update risk protection config.',
      });
    }
  });

  // PART B.5: Admin-only Manual LIVE/PAPER toggle for an individual engine (re-enable auto-paused engine)
  const ALLOWED_ENGINE_KEYS = new Set<EngineKey>([
    'qualified_stocks_options',
    'sensex_options_scalping',
    'precision_rules_engine',
    'directional_momentum',
    'high_vol_options_trail_sl',
    'nifty50_sector_options',
    'algo_engine',
    'tradingview_jay_ganesh_v3',
    'gamma_blast_engine',
  ]);
  app.post('/api/admin/engines/:engineKey/mode', requireAdmin, (req, res) => {
    try {
      const admin = (req as any).authSession;
      const engineKey = String(req.params.engineKey || '').trim() as EngineKey;
      if (!ALLOWED_ENGINE_KEYS.has(engineKey)) {
        return res.status(400).json({ success: false, error: `Unknown engine key: ${engineKey}` });
      }
      const modeRaw = String(req.body?.executionMode || '').toUpperCase();
      if (modeRaw !== 'LIVE' && modeRaw !== 'PAPER') {
        return res.status(400).json({ success: false, error: 'executionMode must be LIVE or PAPER.' });
      }
      const summary = setEngineModeByAdmin(engineKey, modeRaw, admin?.email || 'admin');
      return res.json({ success: true, ...summary });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to update engine execution mode.',
      });
    }
  });

  app.post('/api/admin/engines/auto-pause-toggle', requireAdmin, (req, res) => {
    try {
      const admin = (req as any).authSession;
      const enabled = Boolean(req.body?.autoPauseWeakEngines);
      const summary = setAutoPauseWeakEnginesEnabled(enabled, admin?.email || 'admin');
      return res.json({ success: true, ...summary });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to toggle auto-pause weak engines.',
      });
    }
  });

  // Weekly Loss-Trade Self-Analysis & Rule Optimization (Strictly Admin Role Only)
  app.get('/api/admin/weekly-loss-analysis', requireAdmin, async (_req, res) => {
    try {
      const proposals = await listWeeklyRuleProposals(15);
      const settings = getWeeklyAnalysisSettings();
      const pendingItemsCount = proposals.reduce(
        (sum, p) => sum + p.proposedChanges.filter((c) => c.status === 'PENDING').length,
        0
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        success: true,
        proposals,
        latestProposal: proposals[0] || null,
        pendingItemsCount,
        settings,
        schedulerSecretConfigured: Boolean(
          String(process.env.WEEKLY_ANALYSIS_SCHEDULER_SECRET || '').trim()
        ),
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load weekly loss-trade proposals.',
      });
    }
  });

  app.post('/api/admin/weekly-loss-analysis/settings', requireAdmin, (req, res) => {
    try {
      const admin = (req as any).authSession;
      const enabled = Boolean(req.body?.weekendAutoAnalysisEnabled);
      const settings = updateWeeklyAnalysisSettings(
        { weekendAutoAnalysisEnabled: enabled },
        admin?.email || 'admin'
      );
      return res.json({ success: true, settings });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to update weekly analysis settings.',
      });
    }
  });

  app.post('/api/admin/weekly-loss-analysis/:proposalId/decision', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const proposalId = String(req.params.proposalId || '').trim();
      if (!/^[a-zA-Z0-9_-]{3,128}$/.test(proposalId)) {
        return res.status(400).json({ success: false, error: 'Invalid proposalId format.' });
      }
      const actionRaw = String(req.body?.action || '').trim().toUpperCase();
      if (actionRaw !== 'APPROVE' && actionRaw !== 'REJECT') {
        return res.status(400).json({
          success: false,
          error: 'Invalid decision action. Expected APPROVE or REJECT.',
        });
      }
      const changeId =
        typeof req.body?.changeId === 'string' && req.body.changeId.trim()
          ? req.body.changeId.trim()
          : undefined;
      if (changeId && !/^[a-zA-Z0-9_-]{3,128}$/.test(changeId)) {
        return res.status(400).json({ success: false, error: 'Invalid changeId format.' });
      }

      const proposal = await decideWeeklyRuleProposal({
        proposalId,
        changeId,
        action: actionRaw,
        actorEmail: admin?.email || 'admin',
      });
      return res.json({ success: true, proposal });
    } catch (err: any) {
      return res.status(err?.statusCode || 500).json({
        success: false,
        error: err?.message || 'Failed to record weekly proposal decision.',
      });
    }
  });

  app.post('/api/admin/weekly-loss-analysis/:proposalId/rollback', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const proposalId = String(req.params.proposalId || '').trim();
      if (!/^[a-zA-Z0-9_-]{3,128}$/.test(proposalId)) {
        return res.status(400).json({ success: false, error: 'Invalid proposalId format.' });
      }
      const proposal = await rollbackWeeklyRuleProposal({
        proposalId,
        actorEmail: admin?.email || 'admin',
      });
      return res.json({ success: true, proposal });
    } catch (err: any) {
      return res.status(err?.statusCode || 500).json({
        success: false,
        error: err?.message || 'Failed to roll back rules from snapshot.',
      });
    }
  });

  app.post('/api/admin/tradingview/config', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const nextEnabled = Boolean(req.body?.liveExecutionEnabled);
      const updated = await setTradingViewLiveExecution(nextEnabled, admin.email);
      // Keep centralized systemTradingConfigService rule_sets in lockstep with the TradingView toggle
      try {
        const curCfg = systemTradingConfigService.getConfig();
        const nextRuleSets = {
          ...(curCfg.rule_sets || {
            old_rules_enabled: true,
            new_rules_enabled: true,
            active_rule_set: 'BOTH' as const,
            new_rules_items: {
              fo_price_action_confluence: true,
              first_5m_orb: true,
              tradingview_jay_ganesh_v3: nextEnabled,
            },
          }),
          new_rules_items: {
            fo_price_action_confluence: Boolean(
              curCfg.rule_sets?.new_rules_items?.fo_price_action_confluence ??
                curCfg.fo_entry_confluence?.enabled ??
                true
            ),
            first_5m_orb: Boolean(curCfg.rule_sets?.new_rules_items?.first_5m_orb ?? true),
            tradingview_jay_ganesh_v3: nextEnabled,
          },
        };
        systemTradingConfigService.saveAndApplyAll(
          { rule_sets: nextRuleSets },
          admin.email || 'Admin'
        );
      } catch {
        // Non-fatal SQLite mirror sync
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        liveExecutionEnabled: updated.liveExecutionEnabled,
        firestoreSynced: updated.firestoreSynced,
        updatedAt: updated.updatedAt,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to update TradingView webhook setting.',
      });
    }
  });

  app.post('/api/admin/sensex/config', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const { executionMode: _ignoredSensexMode, explicitLiveAuthorization: _ignoredAuth, ...sensexPatch } =
        req.body || {};
      const updatedConfig = sensexOptionsEngine.updateConfig(sensexPatch, admin.email);
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'SENSEX_OPTIONS_CONFIG_UPDATED',
        entityType: 'Sensex_Options_Config',
        entityId: 'global',
        details: {
          enabled: updatedConfig.enabled,
          directionMode: updatedConfig.directionMode,
          strikePreference: updatedConfig.strikePreference,
          lotQuantity: updatedConfig.lotQuantity,
          riskPerTradeInr: updatedConfig.riskPerTradeInr,
          riskRewardRatio: updatedConfig.riskRewardRatio,
          executionMode: updatedConfig.executionMode,
          autoTradingEnabled: updatedConfig.autoTradingEnabled,
        },
        ipAddress: req.ip,
      });
      const actor = buildSensexActor(admin);
      const dashboard = await sensexOptionsEngine.getDashboardData(actor);
      const auditLogs = sensexOptionsEngine.getAuditLogs(50);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        config: updatedConfig,
        dashboard,
        auditLogs,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update SENSEX Options configuration.',
      });
    }
  });

  // ============================================================================
  // Admin Console High Volume Options Controls (/api/admin/high-volume-options/*)
  // ============================================================================
  app.get('/api/admin/high-volume-options/config', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const actor = buildSensexActor(admin);
      const dashboard = await highVolumeOptionsEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config: dashboard.config, dashboard });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load High Volume Options admin config.',
      });
    }
  });

  app.post('/api/admin/high-volume-options/config', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const { executionMode: _ignoredHvMode, ...hvPatch } = req.body || {};
      const updatedConfig = highVolumeOptionsEngine.updateConfig(hvPatch, admin.email);
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'HIGH_VOLUME_OPTIONS_CONFIG_UPDATED',
        entityType: 'High_Volume_Options_Config',
        entityId: 'global',
        details: {
          enabled: updatedConfig.enabled,
          autoExecuteEnabled: updatedConfig.autoExecuteEnabled,
          executionMode: updatedConfig.executionMode,
          minVolumeSurgeRatio: updatedConfig.minVolumeSurgeRatio,
          minVolumeContracts: updatedConfig.minVolumeContracts,
          minOiChangePercent: updatedConfig.minOiChangePercent,
          defaultLots: updatedConfig.defaultLots,
        },
        ipAddress: req.ip,
      });
      const actor = buildSensexActor(admin);
      const dashboard = await highVolumeOptionsEngine.getDashboardData(actor, { forceRefresh: true });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config: updatedConfig, dashboard });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update High Volume Options config.',
      });
    }
  });

  // ============================================================================
  // Admin Console Global Manual Daily Trade Limit & Quantity (Lots)
  // (/api/admin/trade-limits — Persisted in Firestore app_config + Synced to All Engines)
  // ============================================================================
  app.get('/api/admin/trade-limits', requireAdmin, async (_req, res) => {
    try {
      const cloudState = await readAdminConsoleStateFromFirestore();
      const cloudLimits = cloudState.data?.manualTradeLimits;
      if (
        cloudLimits &&
        Number.isInteger(cloudLimits.dailyTradeLimit) &&
        Number.isInteger(cloudLimits.tradeQuantityLots)
      ) {
        manualTradeLimitsService.updateLimits({
          dailyTradeLimit: cloudLimits.dailyTradeLimit,
          tradeQuantityLots: cloudLimits.tradeQuantityLots,
          actorEmail: cloudLimits.updatedBy || 'firestore-sync',
        });
      }
      const limits = manualTradeLimitsService.getLimits();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, limits });
    } catch (err: any) {
      const status =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 500;
      res.status(status).json({
        success: false,
        errorCode: err instanceof FirestorePersistenceError ? err.errorCode : 'TRADE_LIMITS_READ_ERROR',
        error: err?.message || 'Failed to fetch manual trade limits from Firestore.',
      });
    }
  });

  app.post('/api/admin/trade-limits', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const rawLimit = Number(req.body?.dailyTradeLimit);
      const rawLots = Number(req.body?.tradeQuantityLots);
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
        return res.status(400).json({
          success: false,
          error: 'Daily trade limit must be a whole number between 1 and 100.',
        });
      }
      if (!Number.isInteger(rawLots) || rawLots < 1 || rawLots > 50) {
        return res.status(400).json({
          success: false,
          error: 'Trade quantity (lots) must be a whole number between 1 and 50.',
        });
      }

      const nowIso = new Date().toISOString();
      // Persist to Firestore first and await confirmation BEFORE updating local SQLite/engines
      await mergeAdminConsoleStateInFirestore(
        {
          manualTradeLimits: {
            dailyTradeLimit: rawLimit,
            tradeQuantityLots: rawLots,
            applyToAllRules: true,
            updatedBy: admin.email,
            updatedAt: nowIso,
          },
        },
        admin.email
      );
      const currentSysCfg = systemTradingConfigService.getConfig();
      const clampedGlobalMaxTrades = Math.max(1, Math.min(100, rawLimit));
      await writeGlobalAdminSettingsToFirestore(
        {
          ...currentSysCfg,
          max_trades_per_day: clampedGlobalMaxTrades,
          custom_lot_size_override: rawLots,
        },
        tradingModeService.getMode(),
        admin.email
      );

      const limits = manualTradeLimitsService.updateLimits({
        dailyTradeLimit: rawLimit,
        tradeQuantityLots: rawLots,
        actorEmail: admin.email,
        ipAddress: req.ip,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, limits });
    } catch (err: any) {
      const status =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      res.status(status).json({
        success: false,
        errorCode:
          err instanceof FirestorePersistenceError ? err.errorCode : 'TRADE_LIMITS_SAVE_ERROR',
        error: err?.message || 'Failed to update daily trade limit and quantity.',
      });
    }
  });

  // ============================================================================
  // Admin Console Broker Market Data API Provider Configuration
  // (/api/admin/market-data-provider)
  // ============================================================================
  app.get('/api/admin/market-data-provider', requireAdmin, (_req, res) => {
    try {
      const config = brokerMarketDataService.getPublicConfig();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load Broker Market Data API configuration.',
      });
    }
  });

  app.post('/api/admin/market-data-provider', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const updatedConfig = brokerMarketDataService.updateConfig({
        provider: body.provider,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        accessToken: typeof body.accessToken === 'string' ? body.accessToken : undefined,
        clearCredentials: body.clearCredentials === true,
        actorEmail: admin.email,
        ipAddress: req.ip,
      });

      await mergeAdminConsoleStateInFirestore(
        {
          brokerMarketData: {
            provider: updatedConfig.provider,
            enabled: updatedConfig.enabled,
            updatedBy: admin.email,
            updatedAt: updatedConfig.updatedAt || new Date().toISOString(),
          },
        },
        admin.email
      );

      const actor = buildSensexActor(admin);
      const dashboard = await highVolumeOptionsEngine.getDashboardData(actor, {
        forceRefresh: true,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        config: updatedConfig,
        dashboard: {
          ...dashboard,
          brokerMarketData: updatedConfig,
        },
      });
    } catch (err: any) {
      const status =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      res.status(status).json({
        success: false,
        error: err?.message || 'Failed to save Broker Market Data API settings.',
      });
    }
  });

  // ============================================================================
  // Admin Console Global Manual Daily Trade Limit & Quantity (Lots)
  // (/api/admin/trade-limits — Persisted in Firestore app_config + Synced to All Engines)
  // ============================================================================
  app.get('/api/admin/trade-limits', requireAdmin, async (_req, res) => {
    try {
      const cloudState = await readAdminConsoleStateFromFirestore();
      const cloudLimits = cloudState.data?.manualTradeLimits;
      if (
        cloudLimits &&
        Number.isInteger(cloudLimits.dailyTradeLimit) &&
        Number.isInteger(cloudLimits.tradeQuantityLots)
      ) {
        manualTradeLimitsService.updateLimits({
          dailyTradeLimit: cloudLimits.dailyTradeLimit,
          tradeQuantityLots: cloudLimits.tradeQuantityLots,
          actorEmail: cloudLimits.updatedBy || 'firestore-sync',
        });
      }
      const limits = manualTradeLimitsService.getLimits();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, limits });
    } catch (err: any) {
      const status =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 500;
      res.status(status).json({
        success: false,
        errorCode: err instanceof FirestorePersistenceError ? err.errorCode : 'TRADE_LIMITS_READ_ERROR',
        error: err?.message || 'Failed to fetch manual trade limits from Firestore.',
      });
    }
  });

  app.post('/api/admin/trade-limits', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const rawLimit = Number(req.body?.dailyTradeLimit);
      const rawLots = Number(req.body?.tradeQuantityLots);
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
        return res.status(400).json({
          success: false,
          error: 'Daily trade limit must be a whole number between 1 and 100.',
        });
      }
      if (!Number.isInteger(rawLots) || rawLots < 1 || rawLots > 50) {
        return res.status(400).json({
          success: false,
          error: 'Trade quantity (lots) must be a whole number between 1 and 50.',
        });
      }

      const nowIso = new Date().toISOString();
      // Persist to Firestore first and await confirmation BEFORE updating local SQLite/engines
      await mergeAdminConsoleStateInFirestore(
        {
          manualTradeLimits: {
            dailyTradeLimit: rawLimit,
            tradeQuantityLots: rawLots,
            applyToAllRules: true,
            updatedBy: admin.email,
            updatedAt: nowIso,
          },
        },
        admin.email
      );
      const currentSysCfg = systemTradingConfigService.getConfig();
      const clampedGlobalMaxTrades = Math.max(1, Math.min(100, rawLimit));
      await writeGlobalAdminSettingsToFirestore(
        {
          ...currentSysCfg,
          max_trades_per_day: clampedGlobalMaxTrades,
          custom_lot_size_override: rawLots,
        },
        tradingModeService.getMode(),
        admin.email
      );

      const limits = manualTradeLimitsService.updateLimits({
        dailyTradeLimit: rawLimit,
        tradeQuantityLots: rawLots,
        actorEmail: admin.email,
        ipAddress: req.ip,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, limits });
    } catch (err: any) {
      const status =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      res.status(status).json({
        success: false,
        errorCode:
          err instanceof FirestorePersistenceError ? err.errorCode : 'TRADE_LIMITS_SAVE_ERROR',
        error: err?.message || 'Failed to update daily trade limit and quantity.',
      });
    }
  });

  // ============================================================================
  // Admin Console Broker Market Data API Provider Configuration
  // (/api/admin/market-data-provider)
  // ============================================================================
  app.get('/api/admin/market-data-provider', requireAdmin, (_req, res) => {
    try {
      const config = brokerMarketDataService.getPublicConfig();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load Broker Market Data API configuration.',
      });
    }
  });

  app.post('/api/admin/market-data-provider', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const updatedConfig = brokerMarketDataService.updateConfig({
        provider: body.provider,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        accessToken: typeof body.accessToken === 'string' ? body.accessToken : undefined,
        clearCredentials: body.clearCredentials === true,
        actorEmail: admin.email,
        ipAddress: req.ip,
      });

      await mergeAdminConsoleStateInFirestore(
        {
          brokerMarketData: {
            provider: updatedConfig.provider,
            enabled: updatedConfig.enabled,
            updatedBy: admin.email,
            updatedAt: updatedConfig.updatedAt || new Date().toISOString(),
          },
        },
        admin.email
      );

      const actor = buildSensexActor(admin);
      const dashboard = await highVolumeOptionsEngine.getDashboardData(actor, {
        forceRefresh: true,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        config: updatedConfig,
        dashboard: {
          ...dashboard,
          brokerMarketData: updatedConfig,
        },
      });
    } catch (err: any) {
      const status =
        err instanceof FirestorePersistenceError ? err.statusCode : err?.statusCode || 400;
      res.status(status).json({
        success: false,
        error: err?.message || 'Failed to save Broker Market Data API settings.',
      });
    }
  });

  // ============================================================================
  // Admin Console Strict Directional Momentum Strategy Controls
  // (/api/admin/directional-momentum/*)
  // ============================================================================
  app.get('/api/admin/directional-momentum/config', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const actor = buildSensexActor(admin);
      const dashboard = await directionalMomentumEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config: dashboard.config, dashboard });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load Directional Momentum config.',
      });
    }
  });

  app.post('/api/admin/directional-momentum/config', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const { executionMode: _ignoredDmMode, ...dmPatch } = req.body || {};
      const updatedConfig = directionalMomentumEngine.updateConfig(dmPatch, admin.email);
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'DIRECTIONAL_MOMENTUM_CONFIG_UPDATED',
        entityType: 'Directional_Momentum_Config',
        entityId: 'global',
        details: {
          enabled: updatedConfig.enabled,
          autoExecuteEnabled: updatedConfig.autoExecuteEnabled,
          executionMode: updatedConfig.executionMode,
          paperVerified: updatedConfig.paperVerified,
          minVolumeSurgeRatio: updatedConfig.minVolumeSurgeRatio,
          preferItmOneStrike: updatedConfig.preferItmOneStrike,
          defaultLots: updatedConfig.defaultLots,
        },
        ipAddress: req.ip,
      });
      const actor = buildSensexActor(admin);
      const dashboard = await directionalMomentumEngine.getDashboardData(actor, { forceRefresh: true });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config: updatedConfig, dashboard });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update Directional Momentum config.',
      });
    }
  });

  // ============================================================================
  // Master Trading Control Panel — Persistent System Trading Config (/api/admin/system-trading-config)
  // Always reads/writes directly to Firestore `/app_config/global_admin_settings` & `/app_config/admin_console_state`.
  // ============================================================================
  app.get('/api/admin/system-trading-config', requireAdmin, async (_req, res) => {
    try {
      const { config } = await systemTradingConfigService.readLatestFromFirestoreStrict(
        'admin-cloud-sync'
      );
      const globalTradingModeStatus = await tradingModeService.getStatusFromFirestoreStrict({
        forceIpProbe: false,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        config,
        globalTradingModeStatus,
        configReadiness: systemTradingConfigService.getConfigReadiness(),
      });
    } catch (err: any) {
      if (err instanceof FirestorePersistenceError && err.errorCode === 'FIRESTORE_PERMISSION_DENIED') {
        const fallbackConfig = systemTradingConfigService.getConfig();
        const globalTradingModeStatus = await tradingModeService.getStatus({ forceIpProbe: false });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({
          success: true,
          config: fallbackConfig,
          globalTradingModeStatus,
          configReadiness: systemTradingConfigService.getConfigReadiness(),
          cloudReadFallback: true,
        });
      }
      systemTradingConfigService.markPersistentConfigFailed(
        err?.message || 'Failed to load Settings Console configuration from Firestore.'
      );
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 500;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode || 'FIRESTORE_READ_FAILED',
        configReadiness: systemTradingConfigService.getConfigReadiness(),
        error:
          err?.message ||
          'Failed to load Settings Console configuration from Firestore.',
      });
    }
  });

  // Real-time Combined Engine P/L Aggregator across all active & inactive trading engines
  app.get('/api/portfolio/combined-pnl', requireActiveSubscriptionOrAdmin, (req, res) => {
    try {
      const session = (req as any).authSession;
      const isAdmin = session?.role === 'ADMIN';
      const requestedScope = String(req.query?.scope || '').toUpperCase();
      const scope: 'ADMIN_ALL' | 'SUBSCRIBER' =
        isAdmin && requestedScope !== 'SUBSCRIBER' ? 'ADMIN_ALL' : 'SUBSCRIBER';
      const tradingDate =
        typeof req.query?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
          ? req.query.date
          : undefined;

      const summary = combinedPnlService.getCombinedSummary({
        scope,
        subscriberId: scope === 'SUBSCRIBER' ? String(session?.subscriberId || session?.id || '') : undefined,
        tradingDate,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        summary,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        errorCode: 'COMBINED_PNL_AGGREGATION_ERROR',
        error: err?.message || 'Failed to compute combined engine P/L summary.',
      });
    }
  });

  app.post('/api/admin/system-trading-config', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const explicitVersion =
        body.version !== undefined && Number.isFinite(Number(body.version)) && Number(body.version) >= 1
          ? Math.round(Number(body.version))
          : undefined;
      const clientCloudPersisted = body.cloudPersisted === true;
      let updatedConfig;
      try {
        updatedConfig = await systemTradingConfigService.saveAndApplyAllPersistent(
          body,
          admin.email,
          { explicitVersion }
        );
      } catch (persistErr: any) {
        if (
          clientCloudPersisted &&
          persistErr instanceof FirestorePersistenceError &&
          persistErr.errorCode === 'FIRESTORE_PERMISSION_DENIED'
        ) {
          // Client Admin SDK already wrote directly to Firestore; mirror into SQLite & live engines
          updatedConfig = systemTradingConfigService.saveAndApplyAll(body, admin.email, {
            explicitVersion,
          });
        } else {
          throw persistErr;
        }
      }

      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'SYSTEM_TRADING_CONFIG_UPDATED',
        entityType: 'System_Trading_Config',
        entityId: 'global',
        details: {
          version: updatedConfig.version,
          daily_profit_target_inr: updatedConfig.daily_profit_target_inr,
          daily_max_loss_inr: updatedConfig.daily_max_loss_inr,
          adx_min_threshold: updatedConfig.adx_min_threshold,
          breakout_body_atr_multiplier: updatedConfig.breakout_body_atr_multiplier,
          target_delta_min: updatedConfig.target_delta_min,
          target_delta_max: updatedConfig.target_delta_max,
          max_bid_ask_spread_pct: updatedConfig.max_bid_ask_spread_pct,
          initial_sl_atr_multiplier: updatedConfig.initial_sl_atr_multiplier,
          partial_book_rr: updatedConfig.partial_book_rr,
          runner_trail_mode: updatedConfig.runner_trail_mode,
          time_exit_candles: updatedConfig.time_exit_candles,
          risk_per_trade_pct: updatedConfig.risk_per_trade_pct,
          cooldown_after_2_losses_min: updatedConfig.cooldown_after_2_losses_min,
          daily_profit_lock_trigger_pct: updatedConfig.daily_profit_lock_trigger_pct,
          daily_profit_lock_protect_pct: updatedConfig.daily_profit_lock_protect_pct,
          drawdown_mode_enabled: updatedConfig.drawdown_mode_enabled,
        },
        ipAddress: req.ip,
      });

      // Mirror dedicated app_config/trading_state to stay identical to app_config/global_admin_settings.auto_trading_enabled
      await writeTradingStateToFirestore({
        masterAutoTrading: Boolean(updatedConfig.auto_trading_enabled),
        updatedBy: admin.email || 'admin',
      }).catch((syncErr: any) => {
        console.warn(
          '[SystemConfig] Mirrored app_config/trading_state sync skipped:',
          syncErr?.message || syncErr
        );
      });
      void setPersistentAutoTradeEnabled(
        ADMIN_PERSISTENT_SESSION_ID,
        Boolean(updatedConfig.auto_trading_enabled)
      );

      const globalTradingModeStatus = await tradingModeService.getStatus({ forceIpProbe: false });
      const freshMarketState = marketEngine.refreshMarketData(false);
      const freshOverview = foTradingEngine.getAdminMonitorOverview(freshMarketState);
      subscriptionService
        .syncAllSubscriberExecutionStatesToFirestore({
          globalAutoTradingEnabled: Boolean(updatedConfig.auto_trading_enabled),
          executionMode: tradingModeService.getMode(),
          actorEmail: admin.email,
        })
        .catch(() => {});
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        config: updatedConfig,
        overview: freshOverview,
        globalTradingModeStatus,
        configReadiness: systemTradingConfigService.getConfigReadiness(),
        message: 'All settings saved to Firestore and applied across Paper & Live engines.',
      });
    } catch (err: any) {
      const statusCode = err instanceof FirestorePersistenceError ? err.statusCode : 400;
      res.status(statusCode).json({
        success: false,
        errorCode: err?.errorCode,
        error:
          err?.message ||
          'Failed to save Master Trading Control Panel configuration to Firestore.',
      });
    }
  });

  // ============================================================================
  // Manual Trade Execution, Active Position Overrides & Rule Activity Logs
  // ============================================================================
  app.get('/api/admin/manual-trade/active-positions', requireAdmin, (_req, res) => {
    try {
      const precisionOpen = precisionTradingEngine.getAllOpenPositions().map((p) => ({
        id: p.id,
        source: 'precision' as const,
        symbol: p.symbol,
        tradingsymbol: p.tradingsymbol,
        exchange: p.exchange,
        optionType: p.optionType,
        side: 'BUY' as const,
        lots: p.remainingLots || p.initialLots,
        quantity: p.remainingQuantity || p.initialQuantity,
        entryPrice: p.entryPrice,
        currentPrice: p.currentPremium,
        targetPrice:
          p.targetPrice ?? Number((p.entryPrice + p.initialRiskPerUnit * 2).toFixed(2)),
        stopLossPrice: p.activeStopLoss,
        trailingSlEnabled: p.trailingSlEnabled !== false,
        pnl: p.totalPnl,
        pnlPercent: p.pnlPercent,
        executionMode: p.tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
        brokerOrderId: p.brokerOrderId,
        entryTime: p.entryTime,
      }));

      const algoState = algoEngine.getState();
      const algoOpen = (algoState.activePositions || []).map((p) => {
        const isOpt = p.instrumentType === 'ATM_OPTION';
        return {
          id: p.id,
          source: 'algo' as const,
          symbol: p.symbol,
          tradingsymbol: p.optionSymbol || p.symbol,
          exchange: p.exchange || 'NFO',
          optionType: p.optionType || 'EQ',
          side: p.side,
          lots: p.numberOfLots || 1,
          quantity: p.quantity,
          entryPrice: isOpt ? p.optionPremium ?? p.entryPrice : p.entryPrice,
          currentPrice: isOpt ? p.currentOptionPremium ?? p.currentPrice : p.currentPrice,
          targetPrice: isOpt ? p.premiumTarget ?? p.targetPrice : p.targetPrice,
          stopLossPrice: isOpt ? p.premiumStopLoss ?? p.stopLossPrice : p.stopLossPrice,
          trailingSlEnabled: Boolean(algoState.trailingStopLossEnabled),
          pnl: p.pnl,
          pnlPercent: p.pnlPercent,
          executionMode: p.executionMode === 'BROKER_LIVE' ? 'LIVE' : 'PAPER',
          brokerOrderId: p.brokerOrderId || null,
          entryTime: p.entryTime,
        };
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        positions: [...precisionOpen, ...algoOpen],
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load active positions.',
      });
    }
  });

  app.post('/api/admin/manual-trade/execute', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const symbol = String(body.symbol || 'NIFTY').trim().toUpperCase();
      if (!/^[A-Z0-9_-]{2,20}$/.test(symbol)) {
        res.status(400).json({ success: false, error: 'Invalid symbol format.' });
        return;
      }
      const optionType: 'CE' | 'PE' = body.optionType === 'PE' ? 'PE' : 'CE';
      const lots =
        body.lots !== undefined && body.lots !== '' && body.lots !== null
          ? Number(body.lots)
          : undefined;
      const entryPrice =
        body.entryPrice !== undefined && body.entryPrice !== '' && body.entryPrice !== null
          ? Number(body.entryPrice)
          : undefined;
      const targetPrice =
        body.targetPrice !== undefined && body.targetPrice !== '' && body.targetPrice !== null
          ? Number(body.targetPrice)
          : undefined;
      const stopLossPrice =
        body.stopLossPrice !== undefined && body.stopLossPrice !== '' && body.stopLossPrice !== null
          ? Number(body.stopLossPrice)
          : undefined;
      const trailingSlEnabled =
        typeof body.trailingSlEnabled === 'boolean' ? body.trailingSlEnabled : undefined;

      const actor = buildSensexActor(admin);
      const trade = await precisionTradingEngine.executeManualAdminTrade({
        symbol,
        optionType,
        lots,
        entryPrice,
        targetPrice,
        stopLossPrice,
        trailingSlEnabled,
        actor,
      });

      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'MANUAL_TRADE_EXECUTED',
        entityType: 'Precision_Engine_Trades',
        entityId: trade.id,
        details: {
          symbol: trade.symbol,
          tradingsymbol: trade.tradingsymbol,
          lots: trade.initialLots,
          quantity: trade.initialQuantity,
          entryPrice: trade.entryPrice,
          targetPrice: trade.targetPrice,
          stopLossPrice: trade.activeStopLoss,
          brokerOrderId: trade.brokerOrderId,
          mode: trade.tradingMode,
        },
        ipAddress: req.ip,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        trade,
        message: `Manual trade placed: ${trade.tradingsymbol} (${trade.initialLots} lots / ${trade.initialQuantity} qty) · Order ID: ${trade.brokerOrderId}`,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to execute manual trade.',
      });
    }
  });

  app.post('/api/admin/manual-trade/modify-position', requireAdmin, (req, res) => {
    try {
      const admin = (req as any).authSession;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const positionId = String(body.positionId || '').trim();
      const source = body.source === 'algo' ? 'algo' : 'precision';
      if (!positionId) {
        res.status(400).json({ success: false, error: 'positionId is required.' });
        return;
      }
      const targetPrice =
        body.targetPrice !== undefined && body.targetPrice !== '' && body.targetPrice !== null
          ? Number(body.targetPrice)
          : undefined;
      const stopLossPrice =
        body.stopLossPrice !== undefined && body.stopLossPrice !== '' && body.stopLossPrice !== null
          ? Number(body.stopLossPrice)
          : undefined;
      const trailingSlEnabled =
        typeof body.trailingSlEnabled === 'boolean' ? body.trailingSlEnabled : undefined;

      const updated =
        source === 'algo'
          ? algoEngine.modifyActivePosition({
              positionId,
              targetPrice,
              stopLossPrice,
              trailingSlEnabled,
              actorEmail: admin.email,
            })
          : precisionTradingEngine.modifyActivePosition({
              tradeId: positionId,
              targetPrice,
              stopLossPrice,
              trailingSlEnabled,
              actorEmail: admin.email,
            });

      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'ACTIVE_POSITION_MODIFIED',
        entityType: source === 'algo' ? 'Algo_Position' : 'Precision_Engine_Trades',
        entityId: positionId,
        details: { targetPrice, stopLossPrice, trailingSlEnabled },
        ipAddress: req.ip,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        position: updated,
        message: 'Active position parameters (Target / SL / Trailing SL) updated immediately.',
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to modify active position.',
      });
    }
  });

  app.get('/api/admin/rule-activity-logs', requireAdmin, (req, res) => {
    try {
      const limit = Math.max(5, Math.min(100, Number(req.query.limit || 40)));
      const logs = precisionTradingEngine.getRecentRuleActivityLogs(limit);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, logs });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load rule activity logs.',
      });
    }
  });

  // ============================================================================
  // Admin Console Upgraded Precision Auto-Trading Ruleset Config (/api/admin/precision-engine/*)
  // ============================================================================
  app.get('/api/admin/precision-engine/config', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const actor = buildSensexActor(admin);
      const dashboard = await precisionTradingEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config: dashboard.config, dashboard });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to load Precision Engine configuration.',
      });
    }
  });

  app.post('/api/admin/precision-engine/config', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const body = req.body || {};
      const patch: Record<string, any> = {};
      if (typeof body.auto_trading_enabled === 'boolean') {
        patch.auto_trading_enabled = body.auto_trading_enabled;
      }
      const numericFields = [
        'max_trades_per_day',
        'max_consecutive_losses',
        'max_risk_per_trade_inr',
        'daily_max_loss_inr',
        'daily_profit_lock_trigger_inr',
        'daily_profit_floor_inr',
        'cooldown_minutes_after_sl',
        'min_signal_score',
        'adx_min_threshold',
        'rsi_bullish_min',
        'rsi_bullish_max',
        'rsi_bearish_min',
        'rsi_bearish_max',
        'volume_surge_multiplier',
        'max_bid_ask_spread',
        'sl_atr_multiplier',
        'breakeven_plus_inr',
        'partial_book_50pct_at_rr',
      ] as const;
      for (const field of numericFields) {
        if (body[field] !== undefined) {
          const val = Number(body[field]);
          if (!Number.isFinite(val)) {
            return res.status(400).json({
              success: false,
              error: `Invalid numeric value for ${field}.`,
            });
          }
          patch[field] = val;
        }
      }

      const updatedConfig = precisionTradingEngine.updateConfig(patch, admin.email);
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'PRECISION_ENGINE_CONFIG_UPDATED',
        entityType: 'Precision_Engine_Config',
        entityId: 'global',
        details: {
          auto_trading_enabled: updatedConfig.auto_trading_enabled,
          max_trades_per_day: updatedConfig.max_trades_per_day,
          max_consecutive_losses: updatedConfig.max_consecutive_losses,
          max_risk_per_trade_inr: updatedConfig.max_risk_per_trade_inr,
          daily_max_loss_inr: updatedConfig.daily_max_loss_inr,
          daily_profit_lock_trigger_inr: updatedConfig.daily_profit_lock_trigger_inr,
          daily_profit_floor_inr: updatedConfig.daily_profit_floor_inr,
          min_signal_score: updatedConfig.min_signal_score,
        },
        ipAddress: req.ip,
      });

      const actor = buildSensexActor(admin);
      const dashboard = await precisionTradingEngine.getDashboardData(actor, { forceRefresh: true });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, config: updatedConfig, dashboard });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to update Precision Engine configuration.',
      });
    }
  });

  app.post('/api/admin/precision-engine/reset-daily-lock', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      const actor = buildSensexActor(admin);
      const targetSubId =
        typeof req.body?.subscriberId === 'string' && req.body.subscriberId.trim()
          ? req.body.subscriberId.trim().slice(0, 64)
          : actor.subscriberId;
      const guardrails = precisionTradingEngine.resetDailyLock(targetSubId, admin.email);
      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: 'PRECISION_ENGINE_DAILY_LOCK_RESET',
        entityType: 'Precision_Engine_Daily_State',
        entityId: targetSubId,
        details: { subscriberId: targetSubId },
        ipAddress: req.ip,
      });
      const dashboard = await precisionTradingEngine.getDashboardData(actor);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, guardrails, dashboard });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to reset daily circuit breaker lock.',
      });
    }
  });

  // ============================================================================
  // Admin Console 24/7 Login-Independent Autonomous Trading Controls
  // (/api/admin/autonomous-trading/*)
  // ============================================================================
  app.get('/api/admin/autonomous-trading/status', requireAdmin, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        status: autonomousTradingDaemon.getStatus(),
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to fetch 24/7 autonomous trading status.',
      });
    }
  });

  app.post('/api/admin/autonomous-trading/control', requireAdmin, async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }

      const action = String(req.body?.action || '').trim().toUpperCase();
      let resultMeta: Record<string, any> = {};
      let updatedStatus = autonomousTradingDaemon.getStatus();

      switch (action) {
        case 'ENABLE':
          updatedStatus = autonomousTradingDaemon.enable(admin.email);
          break;
        case 'DISABLE':
          updatedStatus = autonomousTradingDaemon.disable(admin.email);
          break;
        case 'PAUSE':
          updatedStatus = autonomousTradingDaemon.pause(admin.email);
          break;
        case 'RESUME':
          updatedStatus = autonomousTradingDaemon.resume(admin.email);
          break;
        case 'SET_MODE': {
          return res.status(403).json({
            success: false,
            errorCode: 'TRADING_MODE_CENTRALIZED_IN_SETTINGS',
            error: 'Trading Mode is centralized and can only be changed from Settings.',
          });
        }
        case 'RUN_PAPER_TEST': {
          const cycle = await autonomousTradingDaemon.runCycle('ADMIN_MANUAL', {
            forcePaperTest: true,
            actorEmail: admin.email,
          });
          updatedStatus = autonomousTradingDaemon.getStatus();
          resultMeta = { cycle };
          break;
        }
        case 'RECONCILE_NOW': {
          const recovery = await autonomousTradingDaemon.performStartupRecovery(
            'ADMIN_MANUAL',
            admin.email
          );
          updatedStatus = autonomousTradingDaemon.getStatus();
          resultMeta = { recovery };
          break;
        }
        case 'EMERGENCY_STOP_ALL': {
          const reason =
            typeof req.body?.reason === 'string' && req.body.reason.trim()
              ? req.body.reason.trim().slice(0, 240)
              : 'Admin triggered Emergency STOP ALL TRADING';
          const squareOffOpenPositions = req.body?.squareOffOpenPositions !== false;
          const stopRes = await autonomousTradingDaemon.emergencyStopAll(
            admin.email,
            reason,
            squareOffOpenPositions
          );
          updatedStatus = stopRes.status;
          resultMeta = {
            closedPositions: stopRes.closedPositions,
            cancelledPendingOrders: stopRes.cancelledPendingOrders,
            squareOffOpenPositions,
          };
          break;
        }
        case 'CLEAR_EMERGENCY_STOP':
          updatedStatus = autonomousTradingDaemon.clearEmergencyStop(admin.email);
          break;
        default:
          return res.status(400).json({
            success: false,
            error:
              'Unsupported action. Allowed actions: ENABLE, DISABLE, PAUSE, RESUME, SET_MODE, RUN_PAPER_TEST, RECONCILE_NOW, EMERGENCY_STOP_ALL, CLEAR_EMERGENCY_STOP.',
          });
      }

      subscriptionService.logAudit({
        actorEmail: admin.email,
        actorRole: 'ADMIN',
        action: `AUTONOMOUS_TRADING_${action}`,
        entityType: 'Autonomous_Trading_Daemon_State',
        entityId: 'global',
        details: {
          state: updatedStatus.state,
          executionMode: updatedStatus.executionMode,
          enabled: updatedStatus.enabled,
          paused: updatedStatus.paused,
          emergencyStopActive: updatedStatus.emergencyStopActive,
          ...resultMeta,
        },
        ipAddress: req.ip,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        action,
        status: updatedStatus,
        ...resultMeta,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to apply autonomous trading control.',
      });
    }
  });

  app.get('/api/admin/sensex/audit-logs', (req, res) => {
    const admin = (req as any).authSession;
    if (!admin || admin.role !== 'ADMIN') {
      return res.status(403).json({ success: false, error: 'Admin access required.' });
    }
    const limit = Number(req.query.limit || 60);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      auditLogs: sensexOptionsEngine.getAuditLogs(limit),
    });
  });

  app.post('/api/admin/sensex/square-off-all', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const actor = buildSensexActor(admin);
      const result = await sensexOptionsEngine.squareOffOpenPositions(
        actor,
        'ALL_SUBSCRIBERS',
        'Admin Mandatory Square-Off (All Open SENSEX Positions)'
      );
      const dashboard = await sensexOptionsEngine.getDashboardData(actor);
      const auditLogs = sensexOptionsEngine.getAuditLogs(50);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, ...result, dashboard, auditLogs });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to square off all open SENSEX positions.',
      });
    }
  });

  app.post('/api/admin/sensex/dry-run-order', async (req, res) => {
    try {
      const admin = (req as any).authSession;
      if (!admin || admin.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Admin access required.' });
      }
      const rawSide = String(req.body?.side || 'BUY').toUpperCase();
      const rawOpt = String(req.body?.optionType || 'CE').toUpperCase();
      const side: 'BUY' | 'SELL' = rawSide === 'SELL' ? 'SELL' : 'BUY';
      const optionType: 'CE' | 'PE' = rawOpt === 'PE' ? 'PE' : 'CE';
      const lots = Number.isFinite(Number(req.body?.lots))
        ? Math.max(1, Math.min(20, Math.floor(Number(req.body.lots))))
        : undefined;
      const bufferPoints = Number.isFinite(Number(req.body?.bufferPoints))
        ? Math.max(0.05, Math.min(25, Number(req.body.bufferPoints)))
        : undefined;

      const dryRun = await sensexOptionsEngine.runDryRunBfoOrder({
        side,
        optionType,
        lots,
        bufferPoints,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, dryRun });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'Failed to generate BFO SENSEX dry-run order payload.',
      });
    }
  });

  // Explicit JSON 404 for unknown API routes so production SPA fallback never serves HTML to API calls
  app.use('/api', (_req, res) => {
    res.status(404).json({
      success: false,
      errorCode: 'API_NOT_FOUND',
      error: 'The requested API endpoint does not exist.',
    });
  });

  // In development, initialize Vite middleware asynchronously so port 3000 binds immediately
  // without blocking startup readiness checks; in production, serve built assets directly.
  if (!isProd) {
    const viteReadyPromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          ws: false,
        },
        appType: 'spa',
      })
    );
    viteReadyPromise.catch((err) => {
      console.error('[Vite] Failed to initialize dev middleware:', err?.message || err);
    });

    // Vite 8 @vite/client unconditionally attempts a WebSocket connection to port 24678
    // in middlewareMode even with hmr: false / ws: false, causing console + uncaught errors
    // in single-port reverse-proxied preview environments. Neutralize the transport cleanly.
    app.use('/@vite/client', (req, res, next) => {
      const chunks: Buffer[] = [];
      const origEnd = res.end.bind(res);

      res.write = ((chunk: any, encoding?: any, cb?: any) => {
        if (typeof encoding === 'function') {
          cb = encoding;
          encoding = undefined;
        }
        if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
          chunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8')
          );
        }
        if (typeof cb === 'function') cb();
        return true;
      }) as typeof res.write;

      res.end = ((chunk?: any, encoding?: any, cb?: any) => {
        if (typeof chunk === 'function') {
          cb = chunk;
          chunk = undefined;
        } else if (typeof encoding === 'function') {
          cb = encoding;
          encoding = undefined;
        }
        if (chunk !== undefined && chunk !== null) {
          chunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8')
          );
        }

        if (res.statusCode === 304 || chunks.length === 0) {
          return origEnd(undefined, cb);
        }

        const raw = Buffer.concat(chunks).toString('utf8');
        const patched = raw
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            'transport.connect = async () => {}; transport.disconnect = async () => {}; transport.send = async () => {}; transport.connect(createHMRHandler(handleMessage));'
          )
          .replace('console.debug("[vite] connecting...");', 'console.debug("[vite] HMR disabled.");');

        const buf = Buffer.from(patched, 'utf8');
        if (!res.headersSent) {
          res.setHeader('Content-Length', buf.length);
        }
        return origEnd(buf, cb);
      }) as typeof res.end;

      next();
    });

    // Prevent browsers from mixing a cached /src/* module or stale ?v= Vite dep chunk
    // with freshly loaded React chunks across dev restarts when HMR is disabled.
    app.use((req, res, next) => {
      const reqPath = req.path || '';
      const isDevModuleOrHtml =
        reqPath === '/' ||
        reqPath === '/index.html' ||
        reqPath.startsWith('/src/') ||
        reqPath.startsWith('/node_modules/.vite/deps/');

      if (isDevModuleOrHtml) {
        delete req.headers['if-none-match'];
        delete req.headers['if-modified-since'];

        const origSetHeader = res.setHeader.bind(res);
        res.setHeader = ((name: string, value: any) => {
          if (String(name).toLowerCase() === 'cache-control') {
            return origSetHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
          return origSetHeader(name, value);
        }) as typeof res.setHeader;
        origSetHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      }

      viteReadyPromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch((err) => next(err));
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    const STATIC_MIME: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
      '.webmanifest': 'application/manifest+json; charset=utf-8',
    };
    const compressedStaticCache = new Map<
      string,
      { mtimeMs: number; etag: string; br: Buffer; gzip: Buffer }
    >();

    // Cached Brotli / Gzip static bundle delivery (cuts 3G/4G/5G JS/CSS download size by ~75–80%)
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
      const useBr = acceptEnc.includes('br');
      const useGzip = !useBr && acceptEnc.includes('gzip');
      if (!useBr && !useGzip) return next();

      const rawPath = req.path === '/' ? '/index.html' : req.path;
      const ext = path.extname(rawPath).toLowerCase();
      const mime = STATIC_MIME[ext];
      if (!mime) return next();

      const resolved = path.resolve(distPath, `.${rawPath}`);
      if (!resolved.startsWith(distPath + path.sep)) return next();

      try {
        const stat = fs.statSync(resolved);
        if (!stat.isFile() || stat.size < 1024) return next();

        let entry = compressedStaticCache.get(resolved);
        if (!entry || entry.mtimeMs !== stat.mtimeMs) {
          const rawBuf = fs.readFileSync(resolved);
          const etag = `W/"${crypto.createHash('sha1').update(rawBuf).digest('hex').slice(0, 16)}"`;
          const br = zlib.brotliCompressSync(rawBuf, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
          });
          const gzip = zlib.gzipSync(rawBuf, { level: 6 });
          if (compressedStaticCache.size >= 64) {
            const firstKey = compressedStaticCache.keys().next().value;
            if (firstKey) compressedStaticCache.delete(firstKey);
          }
          entry = { mtimeMs: stat.mtimeMs, etag, br, gzip };
          compressedStaticCache.set(resolved, entry);
        }

        const isUnversionedShell =
          rawPath.endsWith('index.html') ||
          rawPath.endsWith('sw.js') ||
          rawPath.endsWith('registerSW.js') ||
          rawPath.endsWith('manifest.webmanifest');
        const isImmutableAsset = rawPath.startsWith('/assets/');
        res.setHeader(
          'Cache-Control',
          isUnversionedShell
            ? 'no-cache, no-store, must-revalidate'
            : isImmutableAsset
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=604800'
        );
        res.setHeader('ETag', entry.etag);
        res.setHeader('Vary', 'Accept-Encoding');

        if (req.headers['if-none-match'] === entry.etag) {
          return res.status(304).end();
        }

        const outBuf = useBr ? entry.br : entry.gzip;
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Encoding', useBr ? 'br' : 'gzip');
        res.setHeader('Content-Length', outBuf.length);
        if (req.method === 'HEAD') {
          return res.status(200).end();
        }
        return res.status(200).end(outBuf);
      } catch {
        return next();
      }
    });

    app.use(
      express.static(distPath, {
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('index.html') ||
            filePath.endsWith('sw.js') ||
            filePath.endsWith('registerSW.js')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      if (req.path.toLowerCase().startsWith('/admin')) {
        res.setHeader('X-Robots-Tag', 'noindex, no-follow');
      }
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  // Global Express error handler (malformed JSON, unexpected runtime errors)
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      res.status(400).json({
        ok: false,
        success: false,
        errorCode: 'INVALID_JSON',
        error: 'Malformed JSON request payload.',
      });
      return;
    }
    console.error('[ExpressError]', err?.stack || err?.message || err);
    res.status(err?.statusCode || 500).json({
      ok: false,
      success: false,
      errorCode: 'INTERNAL_SERVER_ERROR',
      error: err?.statusCode && err.statusCode < 500 && err?.message
        ? String(err.message)
        : 'An unexpected server error occurred. Please try again.',
    });
  });

  // Always hydrate persistent Admin Settings (`app_config`) & Subscribers (`subscribers`)
  // directly from Google Cloud Firestore BEFORE starting HTTP listener & trading engines
  drawdownTradeSettingsService.ensureSchema();
  let hydratedGlobalAutoTrading: boolean | null = null;
  try {
    const bootCloud = await systemTradingConfigService.bootstrapAndSyncAllEnginesAsync('system-boot');
    hydratedGlobalAutoTrading = Boolean(bootCloud.config.auto_trading_enabled);
    tradingModeService.applyPersistedModeFromFirestore({
      tradingMode: bootCloud.globalTradingMode,
      ...(bootCloud.adminConsoleState?.tradingMode || {}),
    });
    if (
      bootCloud.adminConsoleState?.nifty50SectorOptionsConfig &&
      typeof bootCloud.adminConsoleState.nifty50SectorOptionsConfig === 'object'
    ) {
      nifty50SectorOptionsEngine.updateConfig(
        bootCloud.adminConsoleState.nifty50SectorOptionsConfig as any,
        'system-boot'
      );
    }
    if (
      bootCloud.adminConsoleState?.manualTradeLimits &&
      Number.isInteger(bootCloud.adminConsoleState.manualTradeLimits.dailyTradeLimit) &&
      Number.isInteger(bootCloud.adminConsoleState.manualTradeLimits.tradeQuantityLots)
    ) {
      manualTradeLimitsService.updateLimits({
        dailyTradeLimit: bootCloud.adminConsoleState.manualTradeLimits.dailyTradeLimit,
        tradeQuantityLots: bootCloud.adminConsoleState.manualTradeLimits.tradeQuantityLots,
        actorEmail: bootCloud.adminConsoleState.manualTradeLimits.updatedBy || 'system-boot',
      });
    }
    if (
      bootCloud.adminConsoleState?.brokerMarketData &&
      typeof bootCloud.adminConsoleState.brokerMarketData.provider === 'string'
    ) {
      brokerMarketDataService.updateConfig({
        provider: bootCloud.adminConsoleState.brokerMarketData.provider as any,
        enabled: bootCloud.adminConsoleState.brokerMarketData.enabled,
        actorEmail: bootCloud.adminConsoleState.brokerMarketData.updatedBy || 'system-boot',
      });
    }
    if (
      bootCloud.adminConsoleState?.manualTradeLimits &&
      Number.isInteger(bootCloud.adminConsoleState.manualTradeLimits.dailyTradeLimit) &&
      Number.isInteger(bootCloud.adminConsoleState.manualTradeLimits.tradeQuantityLots)
    ) {
      manualTradeLimitsService.updateLimits({
        dailyTradeLimit: bootCloud.adminConsoleState.manualTradeLimits.dailyTradeLimit,
        tradeQuantityLots: bootCloud.adminConsoleState.manualTradeLimits.tradeQuantityLots,
        actorEmail: bootCloud.adminConsoleState.manualTradeLimits.updatedBy || 'system-boot',
      });
    }
    if (
      bootCloud.adminConsoleState?.brokerMarketData &&
      typeof bootCloud.adminConsoleState.brokerMarketData.provider === 'string'
    ) {
      brokerMarketDataService.updateConfig({
        provider: bootCloud.adminConsoleState.brokerMarketData.provider as any,
        enabled: bootCloud.adminConsoleState.brokerMarketData.enabled,
        actorEmail: bootCloud.adminConsoleState.brokerMarketData.updatedBy || 'system-boot',
      });
    }
    if (
      bootCloud.adminConsoleState?.brokerVault?.verifiedStaticIpv4 &&
      !angelBrokerService.getConnectivityStatus().reservedStaticIp
    ) {
      const rawBootIp = bootCloud.adminConsoleState.brokerVault.verifiedStaticIpv4.trim();
      const migratedBootIp = rawBootIp === '35.221.206.159' ? '34.93.207.42' : rawBootIp;
      if (rawBootIp === '35.221.206.159') {
        console.log(
          '[Boot] Migrated retired asia-east1 static IP 35.221.206.159 -> 34.93.207.42 (Mumbai asia-south1).'
        );
      }
      await angelBrokerService
        .updateRegisteredStaticIps({
          reservedStaticIp: migratedBootIp,
          explicitAdminAuthorization: true,
          actorEmail: 'system-boot',
        })
        .catch(() => {});
    }
    console.log(
      `[Boot] Hydrated Admin Console config from Firestore (v${bootCloud.config.version}, mode=${bootCloud.globalTradingMode}).`
    );
  } catch (err: any) {
    const errMsg = err?.message || String(err || 'Firestore settings unavailable');
    console.error('[Boot] Firestore app_config startup hydration failed (FAIL-CLOSED active):', errMsg);
    systemTradingConfigService.markPersistentConfigFailed(errMsg);
    systemTradingConfigService.bootstrapAndSyncAllEngines('system-boot');
  }

  try {
    const persistedTradingState = await readTradingStateFromFirestore();
    if (hydratedGlobalAutoTrading !== null) {
      // Single source of truth: app_config/global_admin_settings.auto_trading_enabled wins on boot.
      // Reconcile mirrored app_config/trading_state if it drifted from global_admin_settings.
      if (
        !persistedTradingState ||
        persistedTradingState.masterAutoTrading !== hydratedGlobalAutoTrading
      ) {
        await writeTradingStateToFirestore({
          masterAutoTrading: hydratedGlobalAutoTrading,
          updatedBy: 'boot-reconcile',
        }).catch(() => {});
        console.log(
          `[Boot] Reconciled app_config/trading_state -> masterAutoTrading=${hydratedGlobalAutoTrading} (from app_config/global_admin_settings.auto_trading_enabled).`
        );
      }
    } else if (persistedTradingState) {
      // Fallback only if app_config/global_admin_settings could not be hydrated
      foTradingEngine.updateStrategyConfig(
        { isAutoEnabled: persistedTradingState.masterAutoTrading },
        persistedTradingState.updatedBy || 'firestore-boot'
      );
      const cfgNow = foTradingEngine.getStrategyConfig();
      algoEngine.setAlgoEnabled(
        Boolean(persistedTradingState.masterAutoTrading && !cfgNow.emergencyStopActive)
      );
      console.log(
        `[Boot] Fallback hydrated app_config/trading_state (masterAutoTrading=${persistedTradingState.masterAutoTrading}).`
      );
    }
  } catch (err: any) {
    console.warn('[Boot] Firestore trading_state reconciliation skipped:', err?.message || err);
  }

  try {
    const syncedSubscribers = await subscriptionService.syncSubscribersFromFirestoreStrict('system-boot');
    console.log(`[Boot] Hydrated ${syncedSubscribers} subscriber(s) from Firestore.`);
  } catch (err: any) {
    console.error('[Boot] Firestore subscribers startup hydration failed:', err?.message || err);
  }

  try {
    await adminTradingStrategyStore.hydrateFromFirestore();
    systemTradingConfigService.syncAllEngines(
      systemTradingConfigService.getConfig(),
      'system-boot'
    );
  } catch (err: any) {
    console.warn('[Boot] Admin trading strategy Firestore hydration fallback:', err?.message || err);
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 NSE Smart Intraday Scanner Server running on http://0.0.0.0:${PORT}`);
    // Synchronize all trading modules to the single centralized Global Trading Mode and persisted System Trading Config on boot
    tradingModeService.syncAllEngines('system-boot');
    sensexOptionsEngine.startBackgroundScheduler();
    highVolumeOptionsEngine.startBackgroundScheduler();
    precisionTradingEngine.startBackgroundScheduler();
    autonomousTradingDaemon.start();
    hydrateWebhookAtrTslWatcherOnBoot();
    startWeeklyLossAnalysisScheduler();
    gammaBlastEngine.start();

    // Hydrate persistent server-side SmartAPI sessions (Admin + Subscribers) & start 10-min watchdog
    const persistentSessionHooks = {
      hydrateAdminSession: (s: {
        clientId: string;
        apiKey: string;
        mpin: string;
        totpSecret: string;
        jwtToken: string | null;
        refreshToken: string | null;
        feedToken: string | null;
        sessionUpdatedAt: string | null;
      }) => {
        const connInfo = angelBrokerService.getConnectivityStatus();
        angelBrokerService.hydrateFromVault({
          ...s,
          verifiedStaticIpv4: String(connInfo.reservedStaticIp || '34.93.207.42'),
          staticIpVerified: connInfo.staticIpVerificationStatus === 'VERIFIED',
          verifiedAt: connInfo.lastSuccessfulIpVerificationAt || null,
        });
        if (s.clientId && s.apiKey && s.mpin && s.jwtToken) {
          angelAutoSessionManager.syncVerifiedAdminSession({
            clientId: s.clientId,
            apiKey: s.apiKey,
            mpin: s.mpin,
            totpSecret: s.totpSecret || null,
            jwtToken: s.jwtToken,
            refreshToken: s.refreshToken,
            feedToken: s.feedToken,
            actor: 'boot-hydrate',
          });
        }
      },
      autoReloginAdmin: async (reason: string) => {
        const res = await angelAutoSessionManager.autoLoginFromVault(reason);
        return res.success;
      },
      verifyAdminSessionLive: async () => {
        if (!angelBrokerService.hasVerifiedLiveSession()) return false;
        const rms = await angelBrokerService.fetchRMSBalance({ role: 'ADMIN' });
        return Boolean(rms && rms.fetched && angelBrokerService.hasVerifiedLiveSession());
      },
      hydrateSubscriberJwt: (s: {
        email: string;
        brokerName: string;
        apiKey: string;
        apiKeyMasked: string;
        clientCode: string;
        accountName: string;
        jwtToken: string;
        refreshToken: string | null;
        feedToken: string | null;
      }) => {
        angelBrokerService.setSubscriberSession(s);
      },
      autoReloginSubscriber: async (email: string) => {
        return subscriptionService.ensureSubscriberLiveSession(email);
      },
      verifySubscriberSessionLive: async (email: string) => {
        if (!angelBrokerService.hasVerifiedSubscriberSession(email)) return false;
        const rms = await angelBrokerService.fetchRMSBalance({
          subscriberEmail: email,
          role: 'SUBSCRIBER',
        });
        return Boolean(
          rms && rms.fetched && angelBrokerService.hasVerifiedSubscriberSession(email)
        );
      },
    };
    void hydratePersistentSessionsOnBoot(persistentSessionHooks).catch((err: any) => {
      console.warn(
        `[SESSION_PERSIST][FAILED] accountKey=BOOT reason=${err?.message || String(err)}`
      );
    });
    startPersistentSessionWatchdog(persistentSessionHooks);
    void warmTradingViewSecretCache();
    adminTradingStrategyStore.startFirestoreLiveSync();
    // Pre-warm Angel One Scrip Master (including MCX OPTFUT/OPTCOM & FUTCOM) once on boot and refresh daily
    void angelBrokerService.ensureScripMasterLoaded(false).catch(() => {});
    if (dailyScripRefreshTimer) {
      clearInterval(dailyScripRefreshTimer);
      dailyScripRefreshTimer = null;
    }
    dailyScripRefreshTimer = setInterval(() => {
      void angelBrokerService.ensureScripMasterLoaded(true).catch(() => {});
    }, 24 * 60 * 60 * 1000);
    dailyScripRefreshTimer.unref?.();
  });
  // Tune HTTP Keep-Alive to reuse TCP/TLS connections across mobile 3G/4G/5G towers
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  httpServer.on('error', (err: any) => {
    console.error('[FATAL_GUARD] HTTP listen error:', err?.stack || err?.message || err);
    if (err?.code === 'EADDRINUSE') {
      process.exit(1);
    }
  });
}

let dailyScripRefreshTimer: ReturnType<typeof setInterval> | null = null;

process.on('unhandledRejection', (reason: any) => {
  console.error(
    `[FATAL_GUARD] Unhandled promise rejection: ${reason?.message || String(reason)}`,
    reason?.stack || ''
  );
});

process.on('uncaughtException', (err: any) => {
  console.error(
    `[FATAL_GUARD] Uncaught exception: ${err?.message || String(err)}`,
    err?.stack || ''
  );
  if (err?.code === 'EADDRINUSE') {
    process.exit(1);
  }
});

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
