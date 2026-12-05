import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  Unsubscribe,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { DEFAULT_TEMPLATES } from '../data/initialServices';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  AppDatabase,
  ReminderTemplates,
  ServiceItem,
  ThermometerReading,
  WeekData,
  WeeklyRecord,
} from '../types/control';

export type CloudSyncState = 'offline' | 'syncing' | 'synced' | 'local-only' | 'error';

export interface CloudBackupEntry {
  id: string;
  label: string;
  serviceCount: number;
  weekCount: number;
  createdAtIso: string;
  pendingSync: boolean;
  snapshot: AppDatabase;
}

const knownServiceIdsByUser = new Map<string, Set<string>>();
const knownWeekKeysByUser = new Map<string, Set<string>>();

function getKnownServices(uid: string): Set<string> {
  let set = knownServiceIdsByUser.get(uid);
  if (!set) {
    set = new Set<string>();
    knownServiceIdsByUser.set(uid, set);
  }
  return set;
}

function getKnownWeeks(uid: string): Set<string> {
  let set = knownWeekKeysByUser.get(uid);
  if (!set) {
    set = new Set<string>();
    knownWeekKeysByUser.set(uid, set);
  }
  return set;
}

function clip(value: unknown, maxLen: number, fallback = ''): string {
  const str = typeof value === 'string' ? value : fallback;
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

function clipNonEmpty(value: unknown, maxLen: number, fallback: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  const safe = trimmed.length > 0 ? trimmed : fallback;
  return safe.length > maxLen ? safe.slice(0, maxLen) : safe;
}

export function sanitizeValidId(rawId: string, prefix = 'id'): string {
  const cleaned = String(rawId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned.length > 0 ? cleaned : `${prefix}-${Date.now()}`;
}

function isValidWeekKeyFormat(weekKey: string): boolean {
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(weekKey);
}

function isOfflineNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  const code = (error as { code?: string }).code || '';
  return (
    code === 'unavailable' ||
    msg.includes('client is offline') ||
    msg.includes('network') ||
    msg.includes('failed to get document because the client is offline')
  );
}

function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  return new Date().toISOString();
}

function sanitizeReadings(readings?: ThermometerReading[]): ThermometerReading[] | undefined {
  if (!Array.isArray(readings) || readings.length === 0) return undefined;
  return readings.slice(0, 20).map((r, idx) => {
    const clean: ThermometerReading = {
      id: sanitizeValidId(r?.id || `term-${idx + 1}`, 'term'),
      minTemp: clip(r?.minTemp, 24, ''),
      maxTemp: clip(r?.maxTemp, 24, ''),
    };
    if (typeof r?.label === 'string' && r.label.trim().length > 0) {
      clean.label = clip(r.label.trim(), 60);
    }
    if (typeof r?.coldChainAlert === 'boolean') {
      clean.coldChainAlert = r.coldChainAlert;
    }
    if (typeof r?.observation === 'string' && r.observation.length > 0) {
      clean.observation = clip(r.observation, 500);
    }
    return clean;
  });
}

function sanitizeWeeklyRecord(rec: WeeklyRecord | undefined): WeeklyRecord {
  const status =
    rec?.status === 'received' || rec?.status === 'overdue' || rec?.status === 'pending'
      ? rec.status
      : 'pending';
  const clean: WeeklyRecord = { status };
  if (typeof rec?.receivedAt === 'string' && rec.receivedAt.length > 0) {
    clean.receivedAt = clip(rec.receivedAt, 40);
  }
  if (typeof rec?.observation === 'string' && rec.observation.length > 0) {
    clean.observation = clip(rec.observation, 800);
  }
  if (typeof rec?.minTemp === 'string' && rec.minTemp.length > 0) {
    clean.minTemp = clip(rec.minTemp, 24);
  }
  if (typeof rec?.maxTemp === 'string' && rec.maxTemp.length > 0) {
    clean.maxTemp = clip(rec.maxTemp, 24);
  }
  const cleanedReadings = sanitizeReadings(rec?.readings);
  if (cleanedReadings && cleanedReadings.length > 0) {
    clean.readings = cleanedReadings;
  }
  if (typeof rec?.coldChainAlert === 'boolean') {
    clean.coldChainAlert = rec.coldChainAlert;
  }
  if (typeof rec?.reminderSentAt === 'string' && rec.reminderSentAt.length > 0) {
    clean.reminderSentAt = clip(rec.reminderSentAt, 40);
  }
  if (rec?.reminderChannel === 'whatsapp' || rec?.reminderChannel === 'email') {
    clean.reminderChannel = rec.reminderChannel;
  }
  return clean;
}

function sanitizeRecordsMap(
  records: Record<string, WeeklyRecord> | undefined
): Record<string, WeeklyRecord> {
  const out: Record<string, WeeklyRecord> = {};
  if (!records || typeof records !== 'object') return out;
  const entries = Object.entries(records).slice(0, 300);
  for (const [srvId, rec] of entries) {
    if (srvId && rec && typeof rec === 'object') {
      out[sanitizeValidId(srvId, 'srv')] = sanitizeWeeklyRecord(rec);
    }
  }
  return out;
}

function sanitizeServiceForCloud(service: ServiceItem): ServiceItem {
  return {
    id: sanitizeValidId(service.id, 'srv'),
    name: clipNonEmpty(service.name, 120, 'SERVICIO SIN NOMBRE'),
    district: clipNonEmpty(service.district, 100, 'SIN DISTRITO'),
    responsible: clip(service.responsible, 120, ''),
    whatsapp: clip(service.whatsapp, 40, ''),
    email: clip(service.email, 160, ''),
    active: service.active !== false,
  };
}

function sanitizeDatabaseSnapshot(appDb: AppDatabase): AppDatabase {
  const services = (appDb.services || []).slice(0, 300).map(sanitizeServiceForCloud);
  const weekEntries = Object.entries(appDb.weeks || {})
    .filter(([wk]) => isValidWeekKeyFormat(wk))
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 200);
  const weeks: Record<string, WeekData> = {};
  for (const [wk, weekData] of weekEntries) {
    weeks[wk] = {
      weekKey: wk,
      updatedAt: clip(weekData?.updatedAt, 40, new Date().toISOString()),
      records: sanitizeRecordsMap(weekData?.records),
    };
  }
  return {
    version: appDb.version || 1,
    regionTitle: clipNonEmpty(
      appDb.regionTitle,
      160,
      'Control de Temperatura — Red de Servicios'
    ),
    coordinatorName: clipNonEmpty(
      appDb.coordinatorName,
      160,
      'Coordinación PAI / Cadena de Frío'
    ),
    services,
    weeks,
    templates: {
      whatsappTemplate: clip(
        appDb.templates?.whatsappTemplate,
        1500,
        DEFAULT_TEMPLATES.whatsappTemplate
      ),
      emailSubjectTemplate: clip(
        appDb.templates?.emailSubjectTemplate,
        300,
        DEFAULT_TEMPLATES.emailSubjectTemplate
      ),
      emailBodyTemplate: clip(
        appDb.templates?.emailBodyTemplate,
        2500,
        DEFAULT_TEMPLATES.emailBodyTemplate
      ),
    },
  };
}

function buildWorkspacePayload(user: User, appDb: AppDatabase) {
  return {
    uid: user.uid,
    email: clip(user.email, 160, ''),
    displayName: clip(user.displayName, 120, ''),
    regionTitle: clipNonEmpty(
      appDb.regionTitle,
      160,
      'Control de Temperatura — Red de Servicios'
    ),
    coordinatorName: clipNonEmpty(
      appDb.coordinatorName,
      160,
      'Coordinación PAI / Cadena de Frío'
    ),
    whatsappTemplate: clip(
      appDb.templates?.whatsappTemplate,
      1500,
      DEFAULT_TEMPLATES.whatsappTemplate
    ),
    emailSubjectTemplate: clip(
      appDb.templates?.emailSubjectTemplate,
      300,
      DEFAULT_TEMPLATES.emailSubjectTemplate
    ),
    emailBodyTemplate: clip(
      appDb.templates?.emailBodyTemplate,
      2500,
      DEFAULT_TEMPLATES.emailBodyTemplate
    ),
  };
}

async function seedServicesAndWeeksToCloud(uid: string, appDb: AppDatabase): Promise<void> {
  const knownServices = getKnownServices(uid);
  const knownWeeks = getKnownWeeks(uid);

  const servicesToWrite = appDb.services.slice(0, 300);
  const weekEntries = Object.entries(appDb.weeks).filter(([wk]) => isValidWeekKeyFormat(wk));

  type BatchOp = () => void;
  const ops: BatchOp[] = [];
  let batch = writeBatch(db);
  let count = 0;

  const commitBatch = async () => {
    if (count === 0) return;
    const current = batch;
    batch = writeBatch(db);
    count = 0;
    await current.commit();
  };

  for (let i = 0; i < servicesToWrite.length; i++) {
    const clean = sanitizeServiceForCloud(servicesToWrite[i]);
    const srvRef = doc(db, 'users', uid, 'services', clean.id);
    let exists = knownServices.has(clean.id);
    if (!exists) {
      try {
        const snap = await getDoc(srvRef);
        exists = snap.exists();
      } catch (err) {
        if (!isOfflineNetworkError(err)) throw err;
      }
    }

    if (exists) {
      knownServices.add(clean.id);
      batch.update(srvRef, {
        name: clean.name,
        district: clean.district,
        responsible: clean.responsible || '',
        whatsapp: clean.whatsapp || '',
        email: clean.email || '',
        active: clean.active,
        sortOrder: i,
        updatedAt: serverTimestamp(),
      });
    } else {
      knownServices.add(clean.id);
      batch.set(srvRef, {
        ownerId: uid,
        name: clean.name,
        district: clean.district,
        responsible: clean.responsible || '',
        whatsapp: clean.whatsapp || '',
        email: clean.email || '',
        active: clean.active,
        sortOrder: i,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    count++;
    if (count >= 400) {
      await commitBatch();
    }
  }

  for (const [wk, weekData] of weekEntries) {
    const weekRef = doc(db, 'users', uid, 'weeks', wk);
    let exists = knownWeeks.has(wk);
    if (!exists) {
      try {
        const snap = await getDoc(weekRef);
        exists = snap.exists();
      } catch (err) {
        if (!isOfflineNetworkError(err)) throw err;
      }
    }

    if (exists) {
      knownWeeks.add(wk);
      batch.update(weekRef, {
        clientUpdatedAt: clip(weekData.updatedAt, 40, new Date().toISOString()),
        records: sanitizeRecordsMap(weekData.records),
        updatedAt: serverTimestamp(),
      });
    } else {
      knownWeeks.add(wk);
      batch.set(weekRef, {
        ownerId: uid,
        weekKey: wk,
        clientUpdatedAt: clip(weekData.updatedAt, 40, new Date().toISOString()),
        records: sanitizeRecordsMap(weekData.records),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    count++;
    if (count >= 400) {
      await commitBatch();
    }
  }

  void ops;
  await commitBatch();
}

export async function initializeCloudWorkspace(
  user: User,
  localDb: AppDatabase
): Promise<AppDatabase> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let userSnap;
  try {
    userSnap = await getDoc(userRef);
  } catch (error) {
    if (isOfflineNetworkError(error)) {
      return localDb;
    }
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!userSnap.exists()) {
    try {
      await setDoc(userRef, {
        ...buildWorkspacePayload(user, localDb),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      if (isOfflineNetworkError(error)) {
        return localDb;
      }
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }

    try {
      await seedServicesAndWeeksToCloud(uid, localDb);
    } catch (error) {
      if (!isOfflineNetworkError(error)) {
        handleFirestoreError(error, OperationType.WRITE, `${userPath}/services`);
      }
    }
    return localDb;
  }

  // Existing workspace: refresh user identity fields quietly
  const userData = userSnap.data();
  const nextEmail = clip(user.email, 160, '');
  const nextDisplayName = clip(user.displayName, 120, '');
  if (userData.email !== nextEmail || userData.displayName !== nextDisplayName) {
    updateDoc(userRef, {
      email: nextEmail,
      displayName: nextDisplayName,
      updatedAt: serverTimestamp(),
    }).catch((err) => {
      if (!isOfflineNetworkError(err)) {
        console.error('Error updating profile metadata:', err);
      }
    });
  }

  // Load services & weeks
  const servicesPath = `users/${uid}/services`;
  const weeksPath = `users/${uid}/weeks`;
  const knownServices = getKnownServices(uid);
  const knownWeeks = getKnownWeeks(uid);

  let servicesDocs: Array<{ data: ServiceItem; sortOrder: number }> = [];
  try {
    const srvSnap = await getDocs(
      query(collection(db, servicesPath), where('ownerId', '==', uid), limit(300))
    );
    servicesDocs = srvSnap.docs.map((d) => {
      const data = d.data();
      knownServices.add(d.id);
      return {
        sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : 9999,
        data: {
          id: d.id,
          name: data.name === 'PROVADO PARATODO' ? 'PRIVADO PARATODO' : String(data.name || ''),
          district: String(data.district || 'SIN DISTRITO'),
          responsible: typeof data.responsible === 'string' ? data.responsible : '',
          whatsapp: typeof data.whatsapp === 'string' ? data.whatsapp : '',
          email: typeof data.email === 'string' ? data.email : '',
          active: data.active !== false,
        },
      };
    });
    servicesDocs.sort((a, b) => a.sortOrder - b.sortOrder);
  } catch (error) {
    if (!isOfflineNetworkError(error)) {
      handleFirestoreError(error, OperationType.LIST, servicesPath);
    }
    return localDb;
  }

  const cloudWeeks: Record<string, WeekData> = {};
  try {
    const wkSnap = await getDocs(
      query(collection(db, weeksPath), where('ownerId', '==', uid), limit(200))
    );
    for (const d of wkSnap.docs) {
      const data = d.data();
      knownWeeks.add(d.id);
      cloudWeeks[d.id] = {
        weekKey: typeof data.weekKey === 'string' ? data.weekKey : d.id,
        updatedAt:
          typeof data.clientUpdatedAt === 'string'
            ? data.clientUpdatedAt
            : timestampToIso(data.updatedAt),
        records:
          data.records && typeof data.records === 'object'
            ? (data.records as Record<string, WeeklyRecord>)
            : {},
      };
    }
  } catch (error) {
    if (!isOfflineNetworkError(error)) {
      handleFirestoreError(error, OperationType.LIST, weeksPath);
    }
    return localDb;
  }

  // If workspace exists without services (e.g. interrupted initial setup), seed local defaults
  if (servicesDocs.length === 0 && localDb.services.length > 0) {
    try {
      await seedServicesAndWeeksToCloud(uid, localDb);
    } catch (error) {
      if (!isOfflineNetworkError(error)) {
        handleFirestoreError(error, OperationType.WRITE, servicesPath);
      }
    }
    return localDb;
  }

  // Merge local weeks that might not be in cloud yet or have a newer clientUpdatedAt
  const mergedWeeks: Record<string, WeekData> = { ...cloudWeeks };
  for (const [wk, localWeek] of Object.entries(localDb.weeks || {})) {
    const cloudWeek = mergedWeeks[wk];
    if (!cloudWeek) {
      mergedWeeks[wk] = localWeek;
      if (isValidWeekKeyFormat(wk)) {
        syncWeekToCloud(uid, localWeek);
      }
    } else if (
      Object.keys(localWeek.records || {}).length > 0 &&
      Object.keys(cloudWeek.records || {}).length === 0
    ) {
      mergedWeeks[wk] = localWeek;
      if (isValidWeekKeyFormat(wk)) {
        syncWeekToCloud(uid, localWeek);
      }
    }
  }

  return {
    version: localDb.version || 1,
    regionTitle:
      typeof userData.regionTitle === 'string' && userData.regionTitle.length > 0
        ? userData.regionTitle
        : localDb.regionTitle,
    coordinatorName:
      typeof userData.coordinatorName === 'string' && userData.coordinatorName.length > 0
        ? userData.coordinatorName
        : localDb.coordinatorName,
    services: servicesDocs.length > 0 ? servicesDocs.map((s) => s.data) : localDb.services,
    weeks: Object.keys(mergedWeeks).length > 0 ? mergedWeeks : localDb.weeks,
    templates: {
      whatsappTemplate:
        typeof userData.whatsappTemplate === 'string' && userData.whatsappTemplate.length > 0
          ? userData.whatsappTemplate
          : localDb.templates.whatsappTemplate,
      emailSubjectTemplate:
        typeof userData.emailSubjectTemplate === 'string' &&
        userData.emailSubjectTemplate.length > 0
          ? userData.emailSubjectTemplate
          : localDb.templates.emailSubjectTemplate,
      emailBodyTemplate:
        typeof userData.emailBodyTemplate === 'string' && userData.emailBodyTemplate.length > 0
          ? userData.emailBodyTemplate
          : localDb.templates.emailBodyTemplate,
    },
  };
}

export function subscribeToCloudWorkspace(
  uid: string,
  callbacks: {
    onWorkspacePatch: (patch: {
      regionTitle?: string;
      coordinatorName?: string;
      templates?: ReminderTemplates;
    }) => void;
    onServicesSnapshot: (services: ServiceItem[]) => void;
    onWeeksSnapshot: (weeks: Record<string, WeekData>) => void;
    onPendingStateChange: (hasPendingWrites: boolean) => void;
    onError: (err: Error) => void;
  }
): Unsubscribe {
  const pendingFlags = { user: false, services: false, weeks: false };
  const notifyPending = () => {
    callbacks.onPendingStateChange(
      pendingFlags.user || pendingFlags.services || pendingFlags.weeks
    );
  };

  const knownServices = getKnownServices(uid);
  const knownWeeks = getKnownWeeks(uid);

  const userPath = `users/${uid}`;
  const unsubUser = onSnapshot(
    doc(db, 'users', uid),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.user = snap.metadata.hasPendingWrites;
      notifyPending();
      if (!snap.exists()) return;
      const data = snap.data();
      callbacks.onWorkspacePatch({
        regionTitle: typeof data.regionTitle === 'string' ? data.regionTitle : undefined,
        coordinatorName:
          typeof data.coordinatorName === 'string' ? data.coordinatorName : undefined,
        templates: {
          whatsappTemplate:
            typeof data.whatsappTemplate === 'string'
              ? data.whatsappTemplate
              : DEFAULT_TEMPLATES.whatsappTemplate,
          emailSubjectTemplate:
            typeof data.emailSubjectTemplate === 'string'
              ? data.emailSubjectTemplate
              : DEFAULT_TEMPLATES.emailSubjectTemplate,
          emailBodyTemplate:
            typeof data.emailBodyTemplate === 'string'
              ? data.emailBodyTemplate
              : DEFAULT_TEMPLATES.emailBodyTemplate,
        },
      });
    },
    (error) => {
      if (isOfflineNetworkError(error)) return;
      try {
        handleFirestoreError(error, OperationType.GET, userPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  const servicesPath = `users/${uid}/services`;
  const unsubServices = onSnapshot(
    query(collection(db, servicesPath), where('ownerId', '==', uid), limit(300)),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.services = snap.metadata.hasPendingWrites;
      notifyPending();
      if (snap.empty && snap.metadata.fromCache) return;
      const items = snap.docs.map((d) => {
        const data = d.data();
        knownServices.add(d.id);
        return {
          sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : 9999,
          service: {
            id: d.id,
            name:
              data.name === 'PROVADO PARATODO' ? 'PRIVADO PARATODO' : String(data.name || ''),
            district: String(data.district || 'SIN DISTRITO'),
            responsible: typeof data.responsible === 'string' ? data.responsible : '',
            whatsapp: typeof data.whatsapp === 'string' ? data.whatsapp : '',
            email: typeof data.email === 'string' ? data.email : '',
            active: data.active !== false,
          } satisfies ServiceItem,
        };
      });
      items.sort((a, b) => a.sortOrder - b.sortOrder);
      if (items.length > 0) {
        callbacks.onServicesSnapshot(items.map((x) => x.service));
      }
    },
    (error) => {
      if (isOfflineNetworkError(error)) return;
      try {
        handleFirestoreError(error, OperationType.LIST, servicesPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  const weeksPath = `users/${uid}/weeks`;
  const unsubWeeks = onSnapshot(
    query(collection(db, weeksPath), where('ownerId', '==', uid), limit(200)),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.weeks = snap.metadata.hasPendingWrites;
      notifyPending();
      if (snap.empty && snap.metadata.fromCache) return;
      const weeksMap: Record<string, WeekData> = {};
      for (const d of snap.docs) {
        const data = d.data();
        knownWeeks.add(d.id);
        weeksMap[d.id] = {
          weekKey: typeof data.weekKey === 'string' ? data.weekKey : d.id,
          updatedAt:
            typeof data.clientUpdatedAt === 'string'
              ? data.clientUpdatedAt
              : timestampToIso(data.updatedAt),
          records:
            data.records && typeof data.records === 'object'
              ? (data.records as Record<string, WeeklyRecord>)
              : {},
        };
      }
      if (Object.keys(weeksMap).length > 0) {
        callbacks.onWeeksSnapshot(weeksMap);
      }
    },
    (error) => {
      if (isOfflineNetworkError(error)) return;
      try {
        handleFirestoreError(error, OperationType.LIST, weeksPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  return () => {
    unsubUser();
    unsubServices();
    unsubWeeks();
  };
}

export function syncMetaToCloud(
  uid: string,
  regionTitle: string,
  coordinatorName: string,
  onSyncError?: (err: Error) => void
): void {
  const path = `users/${uid}`;
  updateDoc(doc(db, 'users', uid), {
    regionTitle: clipNonEmpty(regionTitle, 160, 'Control de Temperatura — Red de Servicios'),
    coordinatorName: clipNonEmpty(coordinatorName, 160, 'Coordinación PAI / Cadena de Frío'),
    updatedAt: serverTimestamp(),
  }).catch((error) => {
    if (isOfflineNetworkError(error)) return;
    try {
      handleFirestoreError(error, OperationType.UPDATE, path);
    } catch (wrapped) {
      onSyncError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  });
}

export function syncTemplatesToCloud(
  uid: string,
  templates: ReminderTemplates,
  onSyncError?: (err: Error) => void
): void {
  const path = `users/${uid}`;
  updateDoc(doc(db, 'users', uid), {
    whatsappTemplate: clip(templates.whatsappTemplate, 1500, ''),
    emailSubjectTemplate: clip(templates.emailSubjectTemplate, 300, ''),
    emailBodyTemplate: clip(templates.emailBodyTemplate, 2500, ''),
    updatedAt: serverTimestamp(),
  }).catch((error) => {
    if (isOfflineNetworkError(error)) return;
    try {
      handleFirestoreError(error, OperationType.UPDATE, path);
    } catch (wrapped) {
      onSyncError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  });
}

export function syncServiceToCloud(
  uid: string,
  service: ServiceItem,
  sortOrder: number,
  isNew = false,
  onSyncError?: (err: Error) => void
): void {
  const clean = sanitizeServiceForCloud(service);
  const known = getKnownServices(uid);
  const srvPath = `users/${uid}/services/${clean.id}`;
  const srvRef = doc(db, 'users', uid, 'services', clean.id);

  const run = async () => {
    let exists = !isNew && known.has(clean.id);
    if (!isNew && !exists) {
      try {
        const snap = await getDoc(srvRef);
        exists = snap.exists();
      } catch (err) {
        if (!isOfflineNetworkError(err)) throw err;
      }
    }
    if (exists) {
      known.add(clean.id);
      await updateDoc(srvRef, {
        name: clean.name,
        district: clean.district,
        responsible: clean.responsible || '',
        whatsapp: clean.whatsapp || '',
        email: clean.email || '',
        active: clean.active,
        sortOrder,
        updatedAt: serverTimestamp(),
      });
    } else {
      known.add(clean.id);
      await setDoc(srvRef, {
        ownerId: uid,
        name: clean.name,
        district: clean.district,
        responsible: clean.responsible || '',
        whatsapp: clean.whatsapp || '',
        email: clean.email || '',
        active: clean.active,
        sortOrder,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  };

  run().catch((error) => {
    if (isOfflineNetworkError(error)) return;
    try {
      handleFirestoreError(error, OperationType.WRITE, srvPath);
    } catch (wrapped) {
      onSyncError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  });
}

export function deleteServiceFromCloud(
  uid: string,
  serviceId: string,
  onSyncError?: (err: Error) => void
): void {
  const cleanId = sanitizeValidId(serviceId, 'srv');
  const srvPath = `users/${uid}/services/${cleanId}`;
  getKnownServices(uid).delete(cleanId);
  deleteDoc(doc(db, 'users', uid, 'services', cleanId)).catch((error) => {
    if (isOfflineNetworkError(error)) return;
    try {
      handleFirestoreError(error, OperationType.DELETE, srvPath);
    } catch (wrapped) {
      onSyncError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  });
}

export function syncWeekToCloud(
  uid: string,
  weekData: WeekData,
  onSyncError?: (err: Error) => void
): void {
  if (!isValidWeekKeyFormat(weekData.weekKey)) return;
  const known = getKnownWeeks(uid);
  const weekPath = `users/${uid}/weeks/${weekData.weekKey}`;
  const weekRef = doc(db, 'users', uid, 'weeks', weekData.weekKey);
  const sanitizedRecords = sanitizeRecordsMap(weekData.records);
  const clientUpdatedAt = clip(weekData.updatedAt, 40, new Date().toISOString());

  const run = async () => {
    let exists = known.has(weekData.weekKey);
    if (!exists) {
      try {
        const snap = await getDoc(weekRef);
        exists = snap.exists();
      } catch (err) {
        if (!isOfflineNetworkError(err)) {
          throw err;
        }
      }
    }

    if (exists) {
      known.add(weekData.weekKey);
      await updateDoc(weekRef, {
        clientUpdatedAt,
        records: sanitizedRecords,
        updatedAt: serverTimestamp(),
      });
    } else {
      known.add(weekData.weekKey);
      await setDoc(weekRef, {
        ownerId: uid,
        weekKey: weekData.weekKey,
        clientUpdatedAt,
        records: sanitizedRecords,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  };

  run().catch((error) => {
    if (isOfflineNetworkError(error)) return;
    try {
      handleFirestoreError(error, OperationType.WRITE, weekPath);
    } catch (wrapped) {
      onSyncError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  });
}

export async function listCloudBackups(uid: string): Promise<CloudBackupEntry[]> {
  const backupsPath = `users/${uid}/backups`;
  try {
    const snap = await getDocs(
      query(collection(db, backupsPath), where('ownerId', '==', uid), limit(30))
    );
    const list: CloudBackupEntry[] = snap.docs.map((d) => {
      const data = d.data();
      const rawSnap = (data.snapshot || {}) as Partial<AppDatabase>;
      return {
        id: d.id,
        label: String(data.label || 'Copia de respaldo'),
        serviceCount: typeof data.serviceCount === 'number' ? data.serviceCount : 0,
        weekCount: typeof data.weekCount === 'number' ? data.weekCount : 0,
        createdAtIso: timestampToIso(data.createdAt),
        pendingSync: d.metadata.hasPendingWrites,
        snapshot: {
          version: typeof rawSnap.version === 'number' ? rawSnap.version : 1,
          regionTitle: String(
            rawSnap.regionTitle || 'Control de Temperatura — Red de Servicios'
          ),
          coordinatorName: String(
            rawSnap.coordinatorName || 'Coordinación PAI / Cadena de Frío'
          ),
          services: Array.isArray(rawSnap.services) ? rawSnap.services : [],
          weeks:
            rawSnap.weeks && typeof rawSnap.weeks === 'object' ? rawSnap.weeks : {},
          templates: rawSnap.templates || DEFAULT_TEMPLATES,
        },
      };
    });
    list.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
    return list;
  } catch (error) {
    if (isOfflineNetworkError(error)) {
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, backupsPath);
  }
}

export async function createCloudBackup(
  uid: string,
  label: string,
  appDb: AppDatabase
): Promise<{ pendingOffline: boolean }> {
  const backupId = `bkp-${Date.now()}`;
  const backupPath = `users/${uid}/backups/${backupId}`;
  const snapshot = sanitizeDatabaseSnapshot(appDb);
  const payload = {
    ownerId: uid,
    label: clipNonEmpty(label, 120, `Respaldo ${new Date().toLocaleDateString('es-PY')}`),
    serviceCount: snapshot.services.length,
    weekCount: Object.keys(snapshot.weeks).length,
    snapshot,
    createdAt: serverTimestamp(),
  };

  const writePromise = setDoc(doc(db, 'users', uid, 'backups', backupId), payload);

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    writePromise.catch((err) => {
      if (!isOfflineNetworkError(err)) {
        console.error('Offline queued backup write error:', err);
      }
    });
    return { pendingOffline: true };
  }

  try {
    const timedOut = await Promise.race([
      writePromise.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 6000)),
    ]);
    return { pendingOffline: timedOut };
  } catch (error) {
    if (isOfflineNetworkError(error)) {
      return { pendingOffline: true };
    }
    handleFirestoreError(error, OperationType.CREATE, backupPath);
  }
}

export async function deleteCloudBackup(uid: string, backupId: string): Promise<void> {
  const cleanId = sanitizeValidId(backupId, 'bkp');
  const backupPath = `users/${uid}/backups/${cleanId}`;
  const delPromise = deleteDoc(doc(db, 'users', uid, 'backups', cleanId));
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    delPromise.catch(() => {});
    return;
  }
  try {
    await delPromise;
  } catch (error) {
    if (!isOfflineNetworkError(error)) {
      handleFirestoreError(error, OperationType.DELETE, backupPath);
    }
  }
}

export async function syncRestoredDatabaseToCloud(
  user: User,
  restoredDb: AppDatabase,
  previousServices: ServiceItem[]
): Promise<AppDatabase> {
  const uid = user.uid;
  const cleanDb = sanitizeDatabaseSnapshot(restoredDb);
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  const run = async () => {
    let parentExists = false;
    try {
      const snap = await getDoc(userRef);
      parentExists = snap.exists();
    } catch (err) {
      if (!isOfflineNetworkError(err)) throw err;
    }

    if (parentExists) {
      await updateDoc(userRef, {
        ...buildWorkspacePayload(user, cleanDb),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(userRef, {
        ...buildWorkspacePayload(user, cleanDb),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const nextIds = new Set(cleanDb.services.map((s) => s.id));
    for (const prev of previousServices) {
      if (!nextIds.has(prev.id)) {
        deleteServiceFromCloud(uid, prev.id);
      }
    }

    await seedServicesAndWeeksToCloud(uid, cleanDb);
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    run().catch(() => {});
    return cleanDb;
  }

  try {
    await Promise.race([
      run(),
      new Promise<void>((resolve) => setTimeout(resolve, 8000)),
    ]);
  } catch (error) {
    if (!isOfflineNetworkError(error)) {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    }
  }

  return cleanDb;
}
