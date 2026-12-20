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
  sanitizeAdminStrategyInputs,
  validateAdminStrategyInputs,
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
 * from persisted `admin_inputs` to guarantee zero drift.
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
    return {
      configKey: 'trading_strategy',
      admin_inputs: inputs,
      auto_computed: computed,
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
 * Validates inputs strictly, recomputes all auto-computed parameters,
 * and persists both `admin_inputs` and `auto_computed` to `admin_config/trading_strategy`
 * with server-enforced `updated_at` timestamp.
 */
export async function saveAdminTradingStrategyToFirestore(
  rawInputs: AdminStrategyInputs
): Promise<AdminTradingStrategyDocument> {
  const validation = validateAdminStrategyInputs(rawInputs);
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

  const sanitizedInputs = sanitizeAdminStrategyInputs(rawInputs);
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
    updated_by: updatedBy,
    updated_by_uid: user.uid,
    updated_at: serverTimestamp(),
  };

  try {
    // Force-refresh Firebase ID token right before writing so email_verified & claims are current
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
