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
  FIRESTORE_DATABASE_ID,
  firebaseAuth,
  handleFirestoreError,
  OperationType,
  signInFirebaseAdminWithGoogle,
  waitForFirebaseAuthReady,
} from './firebaseConfigService';
import {
  AdminStrategyInputs,
  AdminTradingStrategyDocument,
  computeAutoStrategyParameters,
  DEFAULT_GLOBAL_STRATEGY_CONFIG,
  GlobalStrategyConfig,
  sanitizeAdminStrategyInputs,
  sanitizeGlobalStrategyConfig,
  syncAdminInputsFromGlobalStrategy,
  validateAdminStrategyInputs,
  validateGlobalStrategyConfig,
} from '../types/adminTradingStrategy';

export const ADMIN_STRATEGY_COLLECTION = 'admin_config';
export const ADMIN_STRATEGY_DOC_ID = 'trading_strategy';
export const ADMIN_STRATEGY_PATH = `${ADMIN_STRATEGY_COLLECTION}/${ADMIN_STRATEGY_DOC_ID}`;

function toIsoTimestamp(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (
    typeof val === 'object' &&
    val !== null &&
    'toDate' in val &&
    typeof (val as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return null;
    }
  }
  if (typeof val === 'string' && val.trim()) return val.trim();
  return null;
}

/**
 * Hydrates the centralized Admin Trading Strategy directly from Firestore
 * (`admin_config/trading_strategy`). Recomputes deterministic derived outputs
 * from persisted `admin_inputs` and sanitizes `global_strategy` to guarantee zero drift.
 */
export async function fetchAdminTradingStrategyFromFirestore(): Promise<AdminTradingStrategyDocument | null> {
  await waitForFirebaseAuthReady(1500);
  const ref = doc(db, ADMIN_STRATEGY_COLLECTION, ADMIN_STRATEGY_DOC_ID);
  try {
    const snap = await getDoc(ref);
    if (!snap || !snap.exists()) {
      return null;
    }
    const raw = snap.data() as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') {
      return null;
    }
    const inputs = sanitizeAdminStrategyInputs(
      (raw.admin_inputs as Partial<AdminStrategyInputs>) || null
    );
    const computed = computeAutoStrategyParameters(inputs);
    const globalStrategy = sanitizeGlobalStrategyConfig(
      raw.global_strategy
        ? (raw.global_strategy as Partial<GlobalStrategyConfig>)
        : {
            ...DEFAULT_GLOBAL_STRATEGY_CONFIG,
            disableDailyTargetCap: !inputs.pause_after_target,
            enforceDailyLossLimit: inputs.pause_after_max_loss,
            dailyLossLimitInr: computed.max_daily_loss,
            estimatedChargesBufferPct: inputs.charges_buffer_pct,
          }
    );
    return {
      configKey: 'trading_strategy',
      admin_inputs: inputs,
      auto_computed: computed,
      global_strategy: globalStrategy,
      updated_by: typeof raw.updated_by === 'string' ? raw.updated_by : 'Admin',
      updated_by_uid: typeof raw.updated_by_uid === 'string' ? raw.updated_by_uid : undefined,
      created_at: toIsoTimestamp(raw.created_at),
      updated_at: toIsoTimestamp(raw.updated_at),
    };
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.GET, ADMIN_STRATEGY_PATH);
    }
    return null;
  }
}

/**
 * Validates inputs & unified global strategy strictly, recomputes auto-computed
 * parameters, and persists `admin_inputs`, `auto_computed`, and `global_strategy`
 * to `admin_config/trading_strategy` with server-enforced `updated_at` timestamp.
 */
export async function saveAdminTradingStrategyToFirestore(
  rawInputs: AdminStrategyInputs,
  rawGlobalStrategy?: GlobalStrategyConfig
): Promise<AdminTradingStrategyDocument> {
  const sanitizedGlobal = sanitizeGlobalStrategyConfig(
    rawGlobalStrategy || DEFAULT_GLOBAL_STRATEGY_CONFIG
  );
  const globalValidation = validateGlobalStrategyConfig(sanitizedGlobal);
  if (!globalValidation.valid) {
    const firstGlobalErr =
      Object.values(globalValidation.errors)[0] || 'Invalid global strategy parameters.';
    throw new Error(firstGlobalErr);
  }

  const syncedInputs = rawGlobalStrategy
    ? syncAdminInputsFromGlobalStrategy(rawInputs, sanitizedGlobal)
    : sanitizeAdminStrategyInputs(rawInputs);

  const validation = validateAdminStrategyInputs(syncedInputs);
  if (!validation.valid) {
    const firstError = Object.values(validation.errors)[0] || 'Invalid strategy parameters.';
    throw new Error(firstError);
  }

  let user = firebaseAuth.currentUser;
  if (!user) {
    user = await signInFirebaseAdminWithGoogle();
  }
  if (!user || !user.emailVerified) {
    throw new Error(
      'Please sign in with your verified Administrator Google account to persist strategy changes to Firestore.'
    );
  }

  const sanitizedInputs = sanitizeAdminStrategyInputs(syncedInputs);
  const autoComputed = computeAutoStrategyParameters(sanitizedInputs);
  const updatedBy = String(user.email || user.uid).slice(0, 160);
  const ref = doc(db, ADMIN_STRATEGY_COLLECTION, ADMIN_STRATEGY_DOC_ID);

  let existingSnap = null;
  try {
    existingSnap = await getDoc(ref);
  } catch {
    existingSnap = null;
  }

  const mutablePayload = {
    admin_inputs: sanitizedInputs,
    auto_computed: autoComputed,
    global_strategy: sanitizedGlobal,
    updated_by: updatedBy,
    updated_by_uid: user.uid,
    updated_at: serverTimestamp(),
  };

  try {
    await firebaseAuth.currentUser?.getIdToken(true);
    if (existingSnap && existingSnap.exists()) {
      await updateDoc(ref, mutablePayload);
    } else {
      await setDoc(ref, {
        ...mutablePayload,
        configKey: ADMIN_STRATEGY_DOC_ID,
        created_at: serverTimestamp(),
      });
    }
    const nowIso = new Date().toISOString();
    return {
      configKey: 'trading_strategy',
      admin_inputs: sanitizedInputs,
      auto_computed: autoComputed,
      global_strategy: sanitizedGlobal,
      updated_by: updatedBy,
      updated_by_uid: user.uid,
      created_at:
        existingSnap && existingSnap.exists()
          ? toIsoTimestamp(existingSnap.data()?.created_at) || nowIso
          : nowIso,
      updated_at: nowIso,
    };
  } catch (err: any) {
    console.error('[admin_config/trading_strategy] Firestore save failed:', {
      code: err?.code ?? null,
      message: err?.message ?? String(err),
      email: firebaseAuth.currentUser?.email ?? null,
      uid: firebaseAuth.currentUser?.uid ?? null,
      databaseId: FIRESTORE_DATABASE_ID,
      path: ADMIN_STRATEGY_PATH,
    });
    handleFirestoreError(
      err,
      existingSnap && existingSnap.exists() ? OperationType.UPDATE : OperationType.CREATE,
      ADMIN_STRATEGY_PATH
    );
  }
}
