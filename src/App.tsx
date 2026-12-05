import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudOff,
  FileSpreadsheet,
  FileText,
  Laptop,
  LogOut,
  Moon,
  Printer,
  RefreshCw,
  Shield,
  Sun,
} from 'lucide-react';
import { DashboardPanel } from './components/DashboardPanel';
import {
  DirectoryAndBackupModal,
  ModalSection,
} from './components/DirectoryAndBackupModal';
import { HistoryView } from './components/HistoryView';
import { LoginScreen } from './components/LoginScreen';
import { OfflineBanner } from './components/OfflineBanner';
import { PrintableReport } from './components/PrintableReport';
import { PWAInstallButton } from './components/PWAInstallButton';
import { RemindersCenter } from './components/RemindersCenter';
import { WeeklyChecklist } from './components/WeeklyChecklist';
import {
  formatMondaySpanish,
  getMondayOfDate,
  parseISODateLocal,
  shiftMonday,
} from './data/initialServices';
import { auth } from './firebase';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  ActiveTab,
  AppDatabase,
  ReminderTemplates,
  ServiceItem,
  WeekData,
  WeeklyRecord,
} from './types/control';
import { exportToExcel, exportToPdf } from './utils/exporters';
import {
  deleteServiceFromCloud,
  initializeCloudWorkspace,
  subscribeToCloudWorkspace,
  syncMetaToCloud,
  syncRestoredDatabaseToCloud,
  syncServiceToCloud,
  syncTemplatesToCloud,
  syncWeekToCloud,
} from './utils/firebaseSync';
import { createDefaultDatabase, loadDatabase, saveDatabase } from './utils/storage';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [localPortableMode, setLocalPortableMode] = useState(false);
  const [hasPendingCloudWrites, setHasPendingCloudWrites] = useState(false);
  const [isCloudInitializing, setIsCloudInitializing] = useState(false);
  const isOnline = useOnlineStatus();

  const [db, setDb] = useState<AppDatabase>(() => createDefaultDatabase());
  const [isLoaded, setIsLoaded] = useState(false);
  const [currentWeekKey, setCurrentWeekKey] = useState<string>(() =>
    getMondayOfDate(new Date())
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [selectedDistrictFilter, setSelectedDistrictFilter] = useState<string>('ALL');
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [modalSection, setModalSection] = useState<ModalSection>('windows');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('controlterm_theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // Ignore storage access errors
    }
    return 'light';
  });

  const dbRef = useRef<AppDatabase>(db);
  dbRef.current = db;
  const weekDebounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );
  const pendingWeekQueueRef = useRef<Map<string, WeekData>>(new Map());

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('controlterm_theme', theme);
    } catch {
      // Ignore storage access errors
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const openModal = useCallback((section: ModalSection) => {
    setModalSection(section);
    setShowBackupModal(true);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthChecked(true);
      if (firebaseUser) {
        setLocalPortableMode(false);
      }
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    let active = true;
    loadDatabase().then((loaded) => {
      if (active) {
        setDb(loaded);
        dbRef.current = loaded;
        setIsLoaded(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Initialize & subscribe to Firestore when authenticated (offline-resilient)
  useEffect(() => {
    if (!authChecked || !user || !isLoaded) return;
    let active = true;
    let unsubscribeLive: (() => void) | undefined;

    const uid = user.uid;
    setIsCloudInitializing(true);

    initializeCloudWorkspace(user, dbRef.current)
      .then((syncedDb) => {
        if (!active) return;
        setDb(syncedDb);
        dbRef.current = syncedDb;
        void saveDatabase(syncedDb);
        setIsCloudInitializing(false);

        unsubscribeLive = subscribeToCloudWorkspace(uid, {
          onWorkspacePatch: (patch) => {
            if (!active) return;
            setDb((prev) => {
              const next: AppDatabase = {
                ...prev,
                regionTitle: patch.regionTitle || prev.regionTitle,
                coordinatorName: patch.coordinatorName || prev.coordinatorName,
                templates: patch.templates || prev.templates,
              };
              void saveDatabase(next);
              return next;
            });
          },
          onServicesSnapshot: (services) => {
            if (!active) return;
            setDb((prev) => {
              const next: AppDatabase = { ...prev, services };
              void saveDatabase(next);
              return next;
            });
          },
          onWeeksSnapshot: (cloudWeeks) => {
            if (!active) return;
            setDb((prev) => {
              const mergedWeeks: Record<string, WeekData> = { ...prev.weeks };
              for (const [wk, cloudWeek] of Object.entries(cloudWeeks)) {
                // Skip overwriting weeks currently mid-edit in debounce queue
                if (pendingWeekQueueRef.current.has(wk)) continue;
                mergedWeeks[wk] = cloudWeek;
              }
              const next: AppDatabase = { ...prev, weeks: mergedWeeks };
              void saveDatabase(next);
              return next;
            });
          },
          onPendingStateChange: (pending) => {
            if (active) setHasPendingCloudWrites(pending);
          },
          onError: (err) => {
            console.error('Error de sincronización Firestore:', err);
          },
        });
      })
      .catch((err) => {
        if (active) {
          setIsCloudInitializing(false);
          console.error('Error inicializando espacio de trabajo Firebase:', err);
        }
      });

    return () => {
      active = false;
      if (unsubscribeLive) unsubscribeLive();
    };
  }, [authChecked, user, isLoaded]);

  const flushPendingWeekSyncs = useCallback(() => {
    const uid = user?.uid;
    for (const [wk, timer] of weekDebounceTimersRef.current.entries()) {
      clearTimeout(timer);
      weekDebounceTimersRef.current.delete(wk);
    }
    if (!uid) {
      pendingWeekQueueRef.current.clear();
      return;
    }
    for (const [wk, weekData] of pendingWeekQueueRef.current.entries()) {
      syncWeekToCloud(uid, weekData);
      pendingWeekQueueRef.current.delete(wk);
    }
  }, [user]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingWeekSyncs();
      }
    };
    window.addEventListener('beforeunload', flushPendingWeekSyncs);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('beforeunload', flushPendingWeekSyncs);
      document.removeEventListener('visibilitychange', handleVisibility);
      flushPendingWeekSyncs();
    };
  }, [flushPendingWeekSyncs]);

  const scheduleWeekCloudSync = useCallback(
    (weekData: WeekData, immediate = false) => {
      if (!user) return;
      const uid = user.uid;
      const wk = weekData.weekKey;
      const existingTimer = weekDebounceTimersRef.current.get(wk);
      if (existingTimer) {
        clearTimeout(existingTimer);
        weekDebounceTimersRef.current.delete(wk);
      }

      if (immediate) {
        pendingWeekQueueRef.current.delete(wk);
        syncWeekToCloud(uid, weekData);
        return;
      }

      pendingWeekQueueRef.current.set(wk, weekData);
      const timer = setTimeout(() => {
        weekDebounceTimersRef.current.delete(wk);
        const latest = pendingWeekQueueRef.current.get(wk);
        pendingWeekQueueRef.current.delete(wk);
        if (latest) {
          syncWeekToCloud(uid, latest);
        }
      }, 750);
      weekDebounceTimersRef.current.set(wk, timer);
    },
    [user]
  );

  const persistDb = useCallback((updater: (prev: AppDatabase) => AppDatabase) => {
    const next = updater(dbRef.current);
    dbRef.current = next;
    setDb(next);
    void saveDatabase(next);
    return next;
  }, []);

  const currentWeekData: WeekData = useMemo(() => {
    return (
      db.weeks[currentWeekKey] || {
        weekKey: currentWeekKey,
        updatedAt: new Date().toISOString(),
        records: {},
      }
    );
  }, [db.weeks, currentWeekKey]);

  const handleUpdateRecord = useCallback(
    (serviceId: string, patch: Partial<WeeklyRecord>) => {
      const nextDb = persistDb((prev) => {
        const existingWeek = prev.weeks[currentWeekKey] || {
          weekKey: currentWeekKey,
          updatedAt: new Date().toISOString(),
          records: {},
        };
        const existingRec = existingWeek.records[serviceId] || { status: 'pending' };
        return {
          ...prev,
          weeks: {
            ...prev.weeks,
            [currentWeekKey]: {
              ...existingWeek,
              updatedAt: new Date().toISOString(),
              records: {
                ...existingWeek.records,
                [serviceId]: {
                  ...existingRec,
                  ...patch,
                },
              },
            },
          },
        };
      });
      const updatedWeek = nextDb.weeks[currentWeekKey];
      if (updatedWeek) {
        const isStatusToggleOnly =
          'status' in patch &&
          !('observation' in patch) &&
          !('minTemp' in patch) &&
          !('maxTemp' in patch) &&
          !('readings' in patch);
        scheduleWeekCloudSync(updatedWeek, isStatusToggleOnly);
      }
    },
    [currentWeekKey, persistDb, scheduleWeekCloudSync]
  );

  const handleMarkDistrictReceived = useCallback(
    (district: string) => {
      const now = new Date().toISOString();
      const nextDb = persistDb((prev) => {
        const existingWeek = prev.weeks[currentWeekKey] || {
          weekKey: currentWeekKey,
          updatedAt: now,
          records: {},
        };
        const nextRecords = { ...existingWeek.records };
        for (const srv of prev.services) {
          if (srv.active && srv.district === district) {
            const cur = nextRecords[srv.id];
            nextRecords[srv.id] = {
              ...(cur || {}),
              status: 'received',
              receivedAt: cur?.receivedAt || now,
            };
          }
        }
        return {
          ...prev,
          weeks: {
            ...prev.weeks,
            [currentWeekKey]: {
              ...existingWeek,
              updatedAt: now,
              records: nextRecords,
            },
          },
        };
      });
      const updatedWeek = nextDb.weeks[currentWeekKey];
      if (updatedWeek) {
        scheduleWeekCloudSync(updatedWeek, true);
      }
    },
    [currentWeekKey, persistDb, scheduleWeekCloudSync]
  );

  const handleUpdateServiceContact = useCallback(
    (
      serviceId: string,
      patch: Partial<Pick<ServiceItem, 'responsible' | 'whatsapp' | 'email'>>
    ) => {
      const nextDb = persistDb((prev) => ({
        ...prev,
        services: prev.services.map((s) =>
          s.id === serviceId ? { ...s, ...patch } : s
        ),
      }));
      if (user) {
        const idx = nextDb.services.findIndex((s) => s.id === serviceId);
        if (idx >= 0) {
          syncServiceToCloud(user.uid, nextDb.services[idx], idx);
        }
      }
    },
    [persistDb, user]
  );

  const handleUpdateTemplates = useCallback(
    (templates: ReminderTemplates) => {
      persistDb((prev) => ({ ...prev, templates }));
      if (user) {
        syncTemplatesToCloud(user.uid, templates);
      }
    },
    [persistDb, user]
  );

  const handleUpdateMeta = useCallback(
    (regionTitle: string, coordinatorName: string) => {
      persistDb((prev) => ({ ...prev, regionTitle, coordinatorName }));
      if (user) {
        syncMetaToCloud(user.uid, regionTitle, coordinatorName);
      }
    },
    [persistDb, user]
  );

  const handleAddService = useCallback(
    (service: Omit<ServiceItem, 'id'>) => {
      const newId = `srv-${Date.now()}`;
      const nextDb = persistDb((prev) => ({
        ...prev,
        services: [
          ...prev.services,
          {
            ...service,
            id: newId,
          },
        ],
      }));
      if (user) {
        const idx = nextDb.services.findIndex((s) => s.id === newId);
        if (idx >= 0) {
          syncServiceToCloud(user.uid, nextDb.services[idx], idx, true);
        }
      }
    },
    [persistDb, user]
  );

  const handleToggleServiceActive = useCallback(
    (serviceId: string) => {
      const nextDb = persistDb((prev) => ({
        ...prev,
        services: prev.services.map((s) =>
          s.id === serviceId ? { ...s, active: !s.active } : s
        ),
      }));
      if (user) {
        const idx = nextDb.services.findIndex((s) => s.id === serviceId);
        if (idx >= 0) {
          syncServiceToCloud(user.uid, nextDb.services[idx], idx);
        }
      }
    },
    [persistDb, user]
  );

  const handleUpdateServiceInfo = useCallback(
    (serviceId: string, patch: Partial<Pick<ServiceItem, 'name' | 'district'>>) => {
      const nextDb = persistDb((prev) => ({
        ...prev,
        services: prev.services.map((s) =>
          s.id === serviceId ? { ...s, ...patch } : s
        ),
      }));
      if (user) {
        const idx = nextDb.services.findIndex((s) => s.id === serviceId);
        if (idx >= 0) {
          syncServiceToCloud(user.uid, nextDb.services[idx], idx);
        }
      }
    },
    [persistDb, user]
  );

  const handleDeleteService = useCallback(
    (serviceId: string) => {
      persistDb((prev) => ({
        ...prev,
        services: prev.services.filter((s) => s.id !== serviceId),
      }));
      if (user) {
        deleteServiceFromCloud(user.uid, serviceId);
      }
    },
    [persistDb, user]
  );

  const handleRestoreDatabase = useCallback(
    (nextDb: AppDatabase) => {
      const previousServices = dbRef.current.services;
      flushPendingWeekSyncs();
      dbRef.current = nextDb;
      setDb(nextDb);
      void saveDatabase(nextDb);
      if (user) {
        void syncRestoredDatabaseToCloud(user, nextDb, previousServices);
      }
    },
    [flushPendingWeekSyncs, user]
  );

  const handleSignOut = useCallback(async () => {
    flushPendingWeekSyncs();
    if (localPortableMode) {
      setLocalPortableMode(false);
      return;
    }
    try {
      await signOut(auth);
    } catch (err) {
      console.error('Error al cerrar sesión:', err);
    }
  }, [flushPendingWeekSyncs, localPortableMode]);

  const handleDatePickerChange = (rawDate: string) => {
    if (!rawDate) return;
    const mondayKey = getMondayOfDate(parseISODateLocal(rawDate));
    setCurrentWeekKey(mondayKey);
  };

  const thisMondayKey = useMemo(() => getMondayOfDate(new Date()), []);
  const laggingCount = useMemo(() => {
    return db.services
      .filter((s) => s.active)
      .filter((s) => (currentWeekData.records[s.id]?.status || 'pending') !== 'received')
      .length;
  }, [db.services, currentWeekData]);

  if (!authChecked) {
    return (
      <div className="no-print flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-700">
        <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3.5 shadow-sm">
          <RefreshCw className="h-4 w-4 animate-spin text-sky-700" />
          <span className="text-xs font-semibold">Verificando sesión de ControlTerm...</span>
        </div>
      </div>
    );
  }

  if (!user && !localPortableMode) {
    return (
      <LoginScreen
        theme={theme}
        onToggleTheme={toggleTheme}
        onEnterLocalPortableMode={() => setLocalPortableMode(true)}
      />
    );
  }

  return (
    <>
      <div className="no-print min-h-screen bg-slate-50 text-slate-900">
        {/* Strict 3-Zone Top Navigation Bar */}
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
            {/* Zone 1: Single-line Brand Wordmark */}
            <button
              type="button"
              onClick={() => setActiveTab('dashboard')}
              className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
            >
              ControlTerm
            </button>

            {/* Zone 2: Clean single-line text nav links */}
            <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
              <button
                type="button"
                onClick={() => setActiveTab('dashboard')}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'dashboard'
                    ? 'font-semibold text-sky-700 underline decoration-2 underline-offset-8'
                    : 'hover:text-slate-900'
                }`}
              >
                Panel
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('checklist')}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'checklist'
                    ? 'font-semibold text-sky-700 underline decoration-2 underline-offset-8'
                    : 'hover:text-slate-900'
                }`}
              >
                Planilla Lunes
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('reminders')}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'reminders'
                    ? 'font-semibold text-sky-700 underline decoration-2 underline-offset-8'
                    : 'hover:text-slate-900'
                }`}
              >
                Rezagados ({laggingCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'history'
                    ? 'font-semibold text-sky-700 underline decoration-2 underline-offset-8'
                    : 'hover:text-slate-900'
                }`}
              >
                Historial
              </button>
            </nav>

            {/* Zone 3: Cloud Backup + Theme Toggle + Install + Primary Action + Sign Out */}
            <div className="flex items-center gap-2 shrink-0">
              {user && (
                <button
                  type="button"
                  onClick={() => openModal('backup')}
                  title={
                    !isOnline
                      ? 'Sin conexión: cambios guardados localmente y en cola'
                      : isCloudInitializing || hasPendingCloudWrites
                        ? 'Sincronizando cambios con Firebase...'
                        : 'Sincronizado en la nube · Abrir respaldos'
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    !isOnline
                      ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  }`}
                >
                  {!isOnline ? (
                    <>
                      <CloudOff className="h-3.5 w-3.5 text-amber-700" />
                      <span className="hidden lg:inline">Offline</span>
                    </>
                  ) : isCloudInitializing || hasPendingCloudWrites ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-700" />
                      <span className="hidden lg:inline">Sincronizando</span>
                    </>
                  ) : (
                    <>
                      <Cloud className="h-3.5 w-3.5 text-emerald-700" />
                      <span className="hidden lg:inline">Respaldos</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={
                  theme === 'dark'
                    ? 'Cambiar a entorno claro'
                    : 'Cambiar a entorno oscuro'
                }
                title={
                  theme === 'dark'
                    ? 'Cambiar a entorno claro'
                    : 'Cambiar a entorno oscuro'
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {theme === 'dark' ? (
                  <>
                    <Sun className="h-3.5 w-3.5 text-amber-500" />
                    <span className="hidden sm:inline">Claro</span>
                  </>
                ) : (
                  <>
                    <Moon className="h-3.5 w-3.5 text-slate-600" />
                    <span className="hidden sm:inline">Oscuro</span>
                  </>
                )}
              </button>
              <PWAInstallButton />
              <button
                type="button"
                onClick={() => openModal('windows')}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Shield className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">App Local y Servicios</span>
                <span className="sm:hidden">Servicios</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                title={
                  user
                    ? `Cerrar sesión (${user.email || user.displayName || 'Cuenta'})`
                    : 'Volver a la pantalla de acceso'
                }
                aria-label="Cerrar sesión"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {user?.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Usuario'}
                    referrerPolicy="no-referrer"
                    className="h-4 w-4 rounded-full object-cover"
                  />
                ) : null}
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">Salir</span>
              </button>
            </div>
          </div>

          {/* Mobile Nav Row */}
          <div className="flex items-center gap-1 overflow-x-auto border-t border-slate-100 px-4 py-2 md:hidden">
            {(
              [
                ['dashboard', 'Panel'],
                ['checklist', 'Planilla Lunes'],
                ['reminders', `Rezagados (${laggingCount})`],
                ['history', 'Historial'],
              ] as Array<[ActiveTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === key
                    ? 'bg-sky-50 text-sky-800'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </header>

        {/* Workspace Monday Control Bar */}
        <div className="border-b border-slate-200 bg-white/80">
          <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setCurrentWeekKey((k) => shiftMonday(k, -1))}
                aria-label="Lunes anterior"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5">
                <Calendar className="h-4 w-4 text-sky-700 shrink-0" />
                <span className="text-sm font-semibold text-slate-900">
                  {formatMondaySpanish(currentWeekKey)}
                </span>
                <input
                  type="date"
                  value={currentWeekKey}
                  onChange={(e) => handleDatePickerChange(e.target.value)}
                  aria-label="Seleccionar fecha de lunes"
                  className="w-6 cursor-pointer border-0 bg-transparent text-xs text-slate-500 focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={() => setCurrentWeekKey((k) => shiftMonday(k, 1))}
                aria-label="Lunes siguiente"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>

              {currentWeekKey !== thisMondayKey && (
                <button
                  type="button"
                  onClick={() => setCurrentWeekKey(thisMondayKey)}
                  className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-100 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Ir a este lunes
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="hidden text-xs text-slate-500 xl:inline">
                {db.regionTitle}
              </span>
              <span className="hidden text-slate-300 xl:inline" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    currentWeekKey,
                    db.services,
                    currentWeekData,
                    db.regionTitle
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700" />
                <span>Excel</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  exportToPdf(
                    currentWeekKey,
                    db.services,
                    currentWeekData,
                    db.regionTitle,
                    db.coordinatorName
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileText className="h-3.5 w-3.5 text-rose-700" />
                <span>PDF</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Printer className="h-3.5 w-3.5 text-slate-700" />
                <span>Imprimir</span>
              </button>
              <button
                type="button"
                onClick={() => openModal('windows')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-100 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Laptop className="h-3.5 w-3.5 text-sky-700" />
                <span>Ejecutar Local / Windows</span>
              </button>
            </div>
          </div>
        </div>

        {/* Main Content Viewport */}
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
          {!isLoaded ? (
            <div className="space-y-4">
              <div className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                <div className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white" />
                <div className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white" />
                <div className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white" />
                <div className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white" />
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'dashboard' && (
                <DashboardPanel
                  db={db}
                  weekKey={currentWeekKey}
                  weekData={currentWeekData}
                  onSelectDistrict={(district) => {
                    setSelectedDistrictFilter(district);
                    setActiveTab('checklist');
                  }}
                  onGoToChecklist={() => setActiveTab('checklist')}
                  onGoToReminders={() => setActiveTab('reminders')}
                  onExportExcel={() =>
                    exportToExcel(
                      currentWeekKey,
                      db.services,
                      currentWeekData,
                      db.regionTitle
                    )
                  }
                  onExportPdf={() =>
                    exportToPdf(
                      currentWeekKey,
                      db.services,
                      currentWeekData,
                      db.regionTitle,
                      db.coordinatorName
                    )
                  }
                  onPrint={() => window.print()}
                />
              )}

              {activeTab === 'checklist' && (
                <WeeklyChecklist
                  services={db.services}
                  weekKey={currentWeekKey}
                  weekData={currentWeekData}
                  coordinatorName={db.coordinatorName}
                  templates={db.templates}
                  selectedDistrictFilter={selectedDistrictFilter}
                  onChangeDistrictFilter={setSelectedDistrictFilter}
                  onUpdateRecord={handleUpdateRecord}
                  onMarkDistrictReceived={handleMarkDistrictReceived}
                  onUpdateServiceContact={handleUpdateServiceContact}
                  onOpenManageServices={() => openModal('services')}
                />
              )}

              {activeTab === 'reminders' && (
                <RemindersCenter
                  services={db.services}
                  weekKey={currentWeekKey}
                  weekData={currentWeekData}
                  regionTitle={db.regionTitle}
                  coordinatorName={db.coordinatorName}
                  templates={db.templates}
                  onUpdateTemplates={handleUpdateTemplates}
                  onUpdateRecord={handleUpdateRecord}
                  onUpdateServiceContact={handleUpdateServiceContact}
                />
              )}

              {activeTab === 'history' && (
                <HistoryView
                  db={db}
                  currentWeekKey={currentWeekKey}
                  onSelectWeek={(wk) => {
                    setCurrentWeekKey(wk);
                    setActiveTab('checklist');
                  }}
                />
              )}
            </>
          )}
        </main>

        <footer className="mx-auto max-w-7xl border-t border-slate-200 px-4 py-5 text-xs text-slate-500 sm:px-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>
              {db.regionTitle} · Sincronización automática Firebase y almacenamiento offline local
            </span>
            <button
              type="button"
              onClick={() => openModal('backup')}
              className="text-left font-medium text-sky-700 hover:underline sm:text-right cursor-pointer"
            >
              Copias de respaldo en Firebase, cifrado AES-256 o versión local (.html)
            </button>
          </div>
          <div className="mt-2.5 flex flex-col gap-1 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500 sm:flex-row sm:items-center sm:justify-between">
            <span>
              © {new Date().getFullYear()} ControlTerm · Todos los derechos reservados.
            </span>
            <span>
              Desarrollador:{' '}
              <strong className="font-semibold text-slate-700">
                Lucio Pastor Cabrera Olmedo
              </strong>
            </span>
          </div>
        </footer>

        <OfflineBanner />

        {showBackupModal && (
          <DirectoryAndBackupModal
            db={db}
            user={user}
            currentWeekKey={currentWeekKey}
            initialSection={modalSection}
            onClose={() => setShowBackupModal(false)}
            onUpdateMeta={handleUpdateMeta}
            onAddService={handleAddService}
            onUpdateServiceInfo={handleUpdateServiceInfo}
            onToggleServiceActive={handleToggleServiceActive}
            onDeleteService={handleDeleteService}
            onRestoreDatabase={handleRestoreDatabase}
          />
        )}
      </div>

      {/* Print-Only Official Compliance Report */}
      <PrintableReport
        db={db}
        weekKey={currentWeekKey}
        weekData={currentWeekData}
      />
    </>
  );
}
