import React, { useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import {
  Cloud,
  DatabaseBackup,
  HardDrive,
  Loader2,
  Moon,
  Sun,
  ThermometerSnowflake,
  WifiOff,
} from 'lucide-react';
import loginColdChainBg from '../assets/images/login_cold_chain_1796508827136.jpg';
import { auth, googleProvider } from '../firebase';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

interface LoginScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onEnterLocalPortableMode?: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  theme,
  onToggleTheme,
  onEnterLocalPortableMode,
}) => {
  const isOnline = useOnlineStatus();
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const isFileProtocol =
    typeof window !== 'undefined' && window.location.protocol === 'file:';

  const handleGoogleSignIn = async () => {
    setErrorMessage(null);
    if (isFileProtocol) {
      setErrorMessage(
        'En archivos locales abiertos directamente desde el disco (file://), el navegador restringe el inicio de sesión de Google. Usa "Continuar en Modo Local Portátil" o abre la aplicación desde tu enlace web.'
      );
      return;
    }
    if (!isOnline) {
      setErrorMessage(
        'No tienes conexión a internet en este momento. Conéctate una vez para iniciar sesión con tu cuenta; luego la aplicación recordará tu sesión automáticamente incluso sin internet.'
      );
      return;
    }

    setIsSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMessage('Se cerró la ventana de acceso antes de completar el inicio de sesión.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMessage(
          'El navegador bloqueó la ventana emergente de Google. Permite las ventanas emergentes para este sitio e intenta nuevamente.'
        );
      } else if (code === 'auth/network-request-failed') {
        setErrorMessage(
          'Error de red al conectar con Google/Firebase. Verifica tu conexión e intenta nuevamente.'
        );
      } else if (code === 'auth/unauthorized-domain') {
        setErrorMessage(
          'Este dominio aún no está autorizado en Firebase Authentication. Agrégalo en la consola de Firebase (Authentication > Settings > Authorized domains).'
        );
      } else {
        setErrorMessage(
          'No se pudo iniciar sesión con Google. Intenta nuevamente en unos segundos.'
        );
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-slate-950 text-slate-100 flex flex-col">
      {/* Full-bleed Temperature Control / Cold Chain Background */}
      <img
        src={loginColdChainBg}
        alt="Control de temperatura y cadena de frío en unidades de refrigeración clínica"
        referrerPolicy="no-referrer"
        className="absolute inset-0 h-full w-full object-cover object-center select-none"
      />

      {/* Gradient Scrim for Legibility (heavier on left for card, lighter on right to reveal cold-chain equipment) */}
      <div
        aria-hidden="true"
        className={`absolute inset-0 transition-colors ${
          theme === 'dark'
            ? 'bg-gradient-to-r from-slate-950/95 via-slate-950/80 to-slate-950/45'
            : 'bg-gradient-to-r from-slate-950/90 via-slate-900/72 to-sky-950/35'
        }`}
      />

      {/* Subtle Top Bar */}
      <header className="relative z-10 flex items-center justify-between px-5 py-4 sm:px-8">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-600/90 text-white shadow-sm backdrop-blur-xs">
            <ThermometerSnowflake className="h-5 w-5" />
          </div>
          <div>
            <span className="text-base font-bold tracking-tight text-white">ControlTerm</span>
            <p className="text-[11px] font-medium text-sky-200/90">
              Cadena de Frío · Rango Seguro 2°C – 8°C
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={
            theme === 'dark' ? 'Cambiar a entorno claro' : 'Cambiar a entorno oscuro'
          }
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-slate-900/60 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur-md transition-colors hover:bg-slate-900/85 cursor-pointer"
        >
          {theme === 'dark' ? (
            <>
              <Sun className="h-3.5 w-3.5 text-amber-400" />
              <span>Claro</span>
            </>
          ) : (
            <>
              <Moon className="h-3.5 w-3.5 text-sky-200" />
              <span>Oscuro</span>
            </>
          )}
        </button>
      </header>

      {/* Main Content Area: Left-aligned Login Card */}
      <main className="relative z-10 flex flex-1 items-center px-4 py-8 sm:px-8 lg:px-14">
        <div
          className={`w-full max-w-md rounded-2xl border p-6 sm:p-8 shadow-2xl backdrop-blur-xl transition-colors ${
            theme === 'dark'
              ? 'border-slate-700/80 bg-slate-900/90 text-slate-100'
              : 'border-white/30 bg-white/95 text-slate-900'
          }`}
        >
          <div className="inline-flex items-center gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300">
            <ThermometerSnowflake className="h-3.5 w-3.5" />
            <span>Acceso de Coordinación</span>
          </div>

          <h1
            className={`mt-4 text-2xl font-bold tracking-tight ${
              theme === 'dark' ? 'text-white' : 'text-slate-900'
            }`}
          >
            Iniciar sesión en ControlTerm
          </h1>
          <p
            className={`mt-2 text-xs leading-relaxed ${
              theme === 'dark' ? 'text-slate-300' : 'text-slate-600'
            }`}
          >
            Ingresa con tu cuenta de Google para sincronizar automáticamente tus planillas de
            temperatura, servicios y copias de respaldo, con funcionamiento completo incluso sin
            internet.
          </p>

          {!isOnline && (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-400/50 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Sin conexión a internet. Si ya iniciaste sesión previamente en este navegador,
                tu acceso se restaura automáticamente; de lo contrario conéctate una vez para
                autorizar tu cuenta.
              </span>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="mt-4 rounded-lg border border-rose-400/50 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300"
            >
              {errorMessage}
            </div>
          )}

          <div className="mt-6 space-y-3">
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={isSigningIn}
              className={`flex w-full items-center justify-center gap-3 rounded-xl border px-4 py-3 text-sm font-semibold shadow-xs transition-all cursor-pointer disabled:opacity-60 ${
                theme === 'dark'
                  ? 'border-slate-600 bg-white text-slate-900 hover:bg-slate-100'
                  : 'border-slate-300 bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              {isSigningIn ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.8-5.5 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.2 14.7 2.2 12 2.2 6.6 2.2 2.2 6.6 2.2 12s4.4 9.8 9.8 9.8c5.7 0 9.4-4 9.4-9.6 0-.6-.1-1.1-.2-1.6H12z"
                  />
                  <path
                    fill="#34A853"
                    d="M3.3 7.3l3.2 2.3C7.4 7.4 9.5 6 12 6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.2 14.7 2.2 12 2.2 8.2 2.2 4.9 4.3 3.3 7.3z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M12 21.8c2.6 0 4.8-.9 6.4-2.4l-3-2.5c-.8.6-1.9 1-3.4 1-2.6 0-4.8-1.7-5.6-4.1l-3.2 2.5c1.6 3.2 4.9 5.5 8.8 5.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M21.4 12.2c0-.7-.1-1.3-.2-2H12v3.9h5.5c-.3 1.3-1 2.4-2.1 3.1l3 2.5c1.8-1.6 3-4.1 3-7.5z"
                  />
                </svg>
              )}
              <span>{isSigningIn ? 'Conectando cuenta...' : 'Ingresar con Google'}</span>
            </button>

            {isFileProtocol && onEnterLocalPortableMode && (
              <button
                type="button"
                onClick={onEnterLocalPortableMode}
                className={`flex w-full items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                  theme === 'dark'
                    ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                    : 'border-slate-300 bg-slate-100 text-slate-800 hover:bg-slate-200'
                }`}
              >
                <HardDrive className="h-4 w-4 text-sky-600" />
                <span>Continuar en Modo Local Portátil (archivo .html)</span>
              </button>
            )}
          </div>

          <div
            className={`mt-6 space-y-2.5 border-t pt-5 text-xs ${
              theme === 'dark'
                ? 'border-slate-800 text-slate-300'
                : 'border-slate-200 text-slate-600'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <Cloud className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
              <span>Guardado y sincronización automática con Firebase Firestore</span>
            </div>
            <div className="flex items-center gap-2.5">
              <DatabaseBackup className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>Copias de respaldo en la nube y exportación cifrada AES-256</span>
            </div>
            <div className="flex items-center gap-2.5">
              <HardDrive className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>Operación 100% offline con sincronización automática al reconectar</span>
            </div>
          </div>
        </div>
      </main>

      {/* Footer Copyright */}
      <footer className="relative z-10 border-t border-white/10 bg-slate-950/60 px-5 py-3 text-[11px] text-slate-300 backdrop-blur-md sm:px-8">
        <div className="mx-auto flex max-w-7xl flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <span>
            © {new Date().getFullYear()} ControlTerm · Todos los derechos reservados.
          </span>
          <span>
            Desarrollador:{' '}
            <strong className="font-semibold text-white">
              Lucio Pastor Cabrera Olmedo
            </strong>
          </span>
        </div>
      </footer>
    </div>
  );
};
