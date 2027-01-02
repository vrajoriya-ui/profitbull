import {
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, firebaseAuth, handleFirestoreError, OperationType } from './firebaseConfigService';
import {
  DEFAULT_GAMMA_BLAST_CONFIG,
  DEFAULT_GAMMA_BLAST_SYMBOLS,
  type GammaBlastConfig,
  type GammaBlastPosition,
} from '../types/gammaBlast';

const GAMMA_CONFIG_PATH = 'admin_config/gamma_blast_engine';
const GAMMA_POSITIONS_COLLECTION = 'gamma_blast_positions';

export function subscribeGammaBlastConfig(
  onUpdate: (cfg: GammaBlastConfig) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const ref = doc(db, 'admin_config', 'gamma_blast_engine');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate({
          ...DEFAULT_GAMMA_BLAST_CONFIG,
          symbols: { ...DEFAULT_GAMMA_BLAST_SYMBOLS },
          liveLogs: [],
        });
        return;
      }
      const data = snap.data() as Partial<GammaBlastConfig>;
      onUpdate({
        ...DEFAULT_GAMMA_BLAST_CONFIG,
        ...data,
        symbols: {
          ...DEFAULT_GAMMA_BLAST_SYMBOLS,
          ...(data.symbols || {}),
        },
        autoSelectNearestExpiry:
          typeof data.autoSelectNearestExpiry === 'boolean'
            ? data.autoSelectNearestExpiry
            : DEFAULT_GAMMA_BLAST_CONFIG.autoSelectNearestExpiry,
        activeTargetIndex: String(
          data.activeTargetIndex || DEFAULT_GAMMA_BLAST_CONFIG.activeTargetIndex
        ).slice(0, 32),
        activeTargetExpiry: String(data.activeTargetExpiry || '').slice(0, 16),
        liveLogs: Array.isArray(data.liveLogs) ? data.liveLogs.map(String).slice(-50) : [],
      });
    },
    (err) => {
      onError?.(err);
      handleFirestoreError(err, OperationType.GET, GAMMA_CONFIG_PATH);
    }
  );
}

export async function saveGammaBlastConfigToFirestore(cfg: GammaBlastConfig): Promise<void> {
  const ref = doc(db, 'admin_config', 'gamma_blast_engine');
  const payload: GammaBlastConfig = {
    enabled: Boolean(cfg.enabled),
    symbols: {
      NIFTY: Boolean(cfg.symbols?.NIFTY),
      BANKNIFTY: Boolean(cfg.symbols?.BANKNIFTY),
      FINNIFTY: Boolean(cfg.symbols?.FINNIFTY),
      MIDCPNIFTY: Boolean(cfg.symbols?.MIDCPNIFTY),
      NIFTYNXT50: Boolean(cfg.symbols?.NIFTYNXT50),
      SENSEX: Boolean(cfg.symbols?.SENSEX),
      BANKEX: Boolean(cfg.symbols?.BANKEX),
      SENSEX50: Boolean(cfg.symbols?.SENSEX50),
    },
    autoSelectNearestExpiry:
      typeof cfg.autoSelectNearestExpiry === 'boolean' ? cfg.autoSelectNearestExpiry : true,
    activeTargetIndex: String(cfg.activeTargetIndex || 'NIFTY').slice(0, 32),
    activeTargetExpiry: String(cfg.activeTargetExpiry || '').slice(0, 16),
    lots: Math.max(1, Math.min(500, Math.round(Number(cfg.lots) || 1))),
    maxDailyAttempts: Math.max(1, Math.min(20, Math.round(Number(cfg.maxDailyAttempts) || 2))),
    dailyAttemptsUsed: Math.max(0, Math.min(100, Math.round(Number(cfg.dailyAttemptsUsed) || 0))),
    lastResetIstDate: String(cfg.lastResetIstDate || '').slice(0, 16),
    timeWindowStart: String(cfg.timeWindowStart || '13:15'),
    timeWindowEnd: String(cfg.timeWindowEnd || '14:45'),
    hardSquareOffTime: String(cfg.hardSquareOffTime || '15:12'),
    squeezeLookbackCandles: Math.max(
      2,
      Math.min(30, Math.round(Number(cfg.squeezeLookbackCandles) || 6))
    ),
    volumeSpikeMultiplier: Math.max(
      1,
      Math.min(10, Number(Number(cfg.volumeSpikeMultiplier || 1.8).toFixed(2)))
    ),
    entryBufferPercent: Math.max(
      0,
      Math.min(10, Number(Number(cfg.entryBufferPercent ?? 1.5).toFixed(2)))
    ),
    gammaInitialSlPercent: Math.max(
      1,
      Math.min(90, Number(Number(cfg.gammaInitialSlPercent || 25).toFixed(2)))
    ),
    gammaBreakevenTriggerPercent: Math.max(
      1,
      Math.min(500, Number(Number(cfg.gammaBreakevenTriggerPercent || 25).toFixed(2)))
    ),
    gammaTrailStartPercent: Math.max(
      1,
      Math.min(500, Number(Number(cfg.gammaTrailStartPercent || 50).toFixed(2)))
    ),
    gammaTrailGapPercent: Math.max(
      1,
      Math.min(90, Number(Number(cfg.gammaTrailGapPercent || 20).toFixed(2)))
    ),
    statusMessage: String(cfg.statusMessage || '').slice(0, 500),
    liveLogs: Array.isArray(cfg.liveLogs) ? cfg.liveLogs.map(String).slice(-50) : [],
    updatedBy: String(firebaseAuth.currentUser?.email || cfg.updatedBy || 'admin').slice(0, 160),
    updatedAt: new Date().toISOString(),
  };

  try {
    await setDoc(ref, payload, { merge: false });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, GAMMA_CONFIG_PATH);
    throw err;
  }
}

export function subscribeGammaBlastPositions(
  onUpdate: (positions: GammaBlastPosition[]) => void
): Unsubscribe {
  const q = query(
    collection(db, GAMMA_POSITIONS_COLLECTION),
    where('strategyTag', '==', 'GAMMA_BLAST')
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: GammaBlastPosition[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as GammaBlastPosition;
        if (data && data.strategyTag === 'GAMMA_BLAST') {
          list.push(data);
        }
      });
      onUpdate(list);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, GAMMA_POSITIONS_COLLECTION);
    }
  );
}
