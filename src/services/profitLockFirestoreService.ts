import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import {
  db,
  firebaseAuth,
  handleFirestoreError,
  OperationType,
} from './firebaseConfigService';
import {
  AdminGlobalTradingRules,
  DEFAULT_GLOBAL_TRADING_RULES,
  IntradayProfitLockState,
  sanitizeGlobalTradingRules,
  sanitizeSubscriberProfitLockConfig,
  SubscriberTradingProfitLockConfig,
} from '../types/profitLockTsl';

export const ADMIN_CONFIG_COLLECTION = 'adminConfig';
export const GLOBAL_TRADING_RULES_DOC_ID = 'globalTradingRules';
export const GLOBAL_TRADING_RULES_PATH = `${ADMIN_CONFIG_COLLECTION}/${GLOBAL_TRADING_RULES_DOC_ID}`;

function toIsoString(value: unknown): string {
  if (!value) return new Date().toISOString();
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as any).toDate === 'function') {
    try {
      return (value as any).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

export async function fetchGlobalTradingRulesFromFirestore(): Promise<AdminGlobalTradingRules | null> {
  const ref = doc(db, ADMIN_CONFIG_COLLECTION, GLOBAL_TRADING_RULES_DOC_ID);
  try {
    const snap = await getDoc(ref);
    if (!snap || !snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    return {
      ...sanitizeGlobalTradingRules(data as Partial<AdminGlobalTradingRules>),
      updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : 'Admin',
      updatedAt: toIsoString(data.updatedAt),
    };
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.GET, GLOBAL_TRADING_RULES_PATH);
    }
    return null;
  }
}

export async function saveGlobalTradingRulesToFirestore(
  rules: AdminGlobalTradingRules
): Promise<boolean> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return false;
  }
  const ref = doc(db, ADMIN_CONFIG_COLLECTION, GLOBAL_TRADING_RULES_DOC_ID);
  const sanitized = sanitizeGlobalTradingRules(rules);

  let existingSnap = null;
  try {
    existingSnap = await getDoc(ref);
  } catch {
    existingSnap = null;
  }

  const mutablePayload = {
    defaultDailyTargetAmount: sanitized.defaultDailyTargetAmount,
    defaultSlippageBuffer: sanitized.defaultSlippageBuffer,
    defaultTrailingMode: sanitized.defaultTrailingMode,
    defaultStepTriggerIncrement: sanitized.defaultStepTriggerIncrement,
    defaultStepFloorIncrement: sanitized.defaultStepFloorIncrement,
    defaultTrailingBuffer: sanitized.defaultTrailingBuffer,
    updatedBy: user.email || user.uid,
    updatedAt: serverTimestamp(),
  };

  try {
    if (existingSnap && existingSnap.exists()) {
      await updateDoc(ref, mutablePayload);
    } else {
      await setDoc(ref, {
        ...mutablePayload,
        configKey: GLOBAL_TRADING_RULES_DOC_ID,
        createdAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(
      error,
      existingSnap && existingSnap.exists() ? OperationType.UPDATE : OperationType.CREATE,
      GLOBAL_TRADING_RULES_PATH
    );
  }
}

export async function fetchSubscriberProfitLockConfigFromFirestore(
  userId: string
): Promise<SubscriberTradingProfitLockConfig | null> {
  if (!userId || !firebaseAuth.currentUser) return null;
  const path = `users/${userId}/tradingConfig/default`;
  const ref = doc(db, 'users', userId, 'tradingConfig', 'default');
  try {
    const snap = await getDoc(ref);
    if (!snap || !snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    return {
      ...sanitizeSubscriberProfitLockConfig(
        userId,
        data as Partial<SubscriberTradingProfitLockConfig>,
        DEFAULT_GLOBAL_TRADING_RULES
      ),
      updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : undefined,
      updatedAt: toIsoString(data.updatedAt),
    };
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.GET, path);
    }
    return null;
  }
}

export async function saveSubscriberProfitLockConfigToFirestore(
  userId: string,
  config: SubscriberTradingProfitLockConfig,
  isAdminActor: boolean
): Promise<boolean> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified || !userId) {
    return false;
  }
  const path = `users/${userId}/tradingConfig/default`;
  const ref = doc(db, 'users', userId, 'tradingConfig', 'default');
  const sanitized = sanitizeSubscriberProfitLockConfig(userId, config, DEFAULT_GLOBAL_TRADING_RULES);

  let existingSnap = null;
  try {
    existingSnap = await getDoc(ref);
  } catch {
    existingSnap = null;
  }

  const basePayload: Record<string, unknown> = {
    dailyTargetAmount: sanitized.dailyTargetAmount,
    slippageBuffer: sanitized.slippageBuffer,
    trailingMode: sanitized.trailingMode,
    stepTriggerIncrement: sanitized.stepTriggerIncrement,
    stepFloorIncrement: sanitized.stepFloorIncrement,
    trailingBuffer: sanitized.trailingBuffer,
    updatedBy: user.email || user.uid,
    updatedAt: serverTimestamp(),
  };

  if (isAdminActor) {
    basePayload.adminEnforcedTarget = Boolean(sanitized.adminEnforcedTarget);
    basePayload.adminOverrideTargetAmount =
      sanitized.adminEnforcedTarget && sanitized.adminOverrideTargetAmount != null
        ? sanitized.adminOverrideTargetAmount
        : null;
  }

  try {
    if (existingSnap && existingSnap.exists()) {
      const existingData = existingSnap.data() as Record<string, unknown>;
      if (!isAdminActor && existingData?.adminEnforcedTarget === true) {
        delete basePayload.dailyTargetAmount;
      }
      await updateDoc(ref, basePayload);
    } else {
      await setDoc(ref, {
        ...basePayload,
        userId,
        adminEnforcedTarget: isAdminActor ? Boolean(sanitized.adminEnforcedTarget) : false,
        adminOverrideTargetAmount:
          isAdminActor && sanitized.adminEnforcedTarget && sanitized.adminOverrideTargetAmount != null
            ? sanitized.adminOverrideTargetAmount
            : null,
        createdAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(
      error,
      existingSnap && existingSnap.exists() ? OperationType.UPDATE : OperationType.CREATE,
      path
    );
  }
}

export async function fetchIntradayProfitStateFromFirestore(
  userId: string,
  tradeDate: string
): Promise<IntradayProfitLockState | null> {
  if (!userId || !tradeDate || !firebaseAuth.currentUser) return null;
  const path = `users/${userId}/intradayProfitState/${tradeDate}`;
  const ref = doc(db, 'users', userId, 'intradayProfitState', tradeDate);
  try {
    const snap = await getDoc(ref);
    if (!snap || !snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    return {
      userId,
      tradeDate,
      isProfitLocked: Boolean(data.isProfitLocked),
      peakMTM: Number(data.peakMTM || 0),
      activeProfitFloor: Number(data.activeProfitFloor || 0),
      sessionLockedOut: Boolean(data.sessionLockedOut),
      effectiveDailyTarget: Number(data.effectiveDailyTarget || 5000),
      lastNetMTM: Number(data.lastNetMTM || 0),
      lastEventReason: typeof data.breachReason === 'string' ? data.breachReason : null,
      lockedAt: typeof data.lockedAt === 'string' ? data.lockedAt : null,
      squaredOffAt: typeof data.floorBreachedAt === 'string' ? data.floorBreachedAt : null,
      updatedAt: toIsoString(data.updatedAt),
    };
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.GET, path);
    }
    return null;
  }
}
