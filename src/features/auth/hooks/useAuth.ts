import { useState, useCallback } from "react";
import { Platform } from "react-native";
import {
  GoogleSignin,
  isSuccessResponse,
} from "@react-native-google-signin/google-signin";
import * as WebBrowser from "expo-web-browser";
import { useRouter } from "expo-router";
import { API_BASE_URL } from "@/config/api";
import {
  buildGoogleAuthUrl,
  getGoogleAuthRedirectUri,
  googleAuthConfig,
  googleAuthRuntimeConfig,
} from "@/config/auth";
import {
  clearSession,
  getAccessToken,
  getRefreshToken,
  persistSession,
} from "@/features/auth/services/sessionStorage";
import {
  emitSessionExpired,
  isSessionExpired,
  resetSessionExpired,
} from "@/shared/utils/authEvents";
import {
  consumeWebOAuthCorrelation,
  createWebOAuthCorrelation,
} from "./useAuth.utils";

type AppRouter = ReturnType<typeof useRouter>;

export const AUTHENTICATION_ERROR_MESSAGE =
  "No pudimos iniciar sesión. Inténtalo de nuevo.";

const isToken = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

let refreshInFlight: Promise<string> | null = null;
let sessionExpiryInFlight: Promise<void> | null = null;

// ── PKCE helpers ───────────────────────────────────────────────────────────

function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return arrayBufferToBase64Url(digest);
}

// ── Native-only configuration ──────────────────────────────────────────────
if (Platform.OS !== "web") {
  GoogleSignin.configure({
    webClientId: googleAuthConfig.webClientId,
    scopes: [...googleAuthConfig.scopes],
    offlineAccess: true,
    forceCodeForRefreshToken: true,
    iosClientId: googleAuthConfig.iosClientId,
  });
}

WebBrowser.maybeCompleteAuthSession();

/**
 * Authenticates with the backend. Supports two flows:
 * - Native: sends idToken directly
 * - Web (code flow): sends authorization code + code_verifier (PKCE)
 */
async function authenticateWithBackend(
  idToken: string | null,
  serverAuthCode: string | undefined,
  user: {
    givenName?: string | null;
    familyName?: string | null;
    email?: string | null;
    photo?: string | null;
  },
  router: AppRouter,
  nonce?: string,
  code?: string,
  codeVerifier?: string,
  redirectUri?: string,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);

  try {
    const body: Record<string, string> = {};

    if (code) {
      body.code = code;
      if (codeVerifier) body.codeVerifier = codeVerifier;
      if (redirectUri) body.redirectUri = redirectUri;
    } else if (idToken) {
      body.token = idToken;
      if (serverAuthCode) body.serverAuthCode = serverAuthCode;
      if (nonce) body.nonce = nonce;
    }

    const res = await fetch(`${API_BASE_URL}/login/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const data = await res.json();

    if (!res.ok || !isToken(data?.accessToken)) {
      throw new Error("Backend authentication failed.");
    }

    resetSessionExpired();
    await persistSession({
      accessToken: data.accessToken,
      refreshToken: isToken(data.refreshToken) ? data.refreshToken : undefined,
      user: {
        givenName: user.givenName ?? undefined,
        familyName: user.familyName ?? undefined,
        email: user.email ?? undefined,
        photo: user.photo ?? undefined,
      },
    });
    router.replace("/");
  } finally {
    clearTimeout(timeout);
  }
}

export const useGoogleSignIn = (router: AppRouter) => {
  const [isLoading, setIsLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const handleSignIn = useCallback(async () => {
    setAuthError(null);
    setIsLoading(true);
    try {
      if (Platform.OS === "web") {
        // ── Web OAuth: Authorization Code + PKCE (OAuth 2.1, modern flow) ──
        console.log("Iniciando sesión con Google (web)...");

        const correlation = createWebOAuthCorrelation();
        const codeChallenge = await generateCodeChallenge(
          correlation.codeVerifier,
        );

        sessionStorage.setItem(
          googleAuthRuntimeConfig.storageKeys.correlation,
          JSON.stringify(correlation),
        );

        const authUrl = buildGoogleAuthUrl({
          origin: window.location.origin,
          codeChallenge,
          state: correlation.state,
        });

        sessionStorage.setItem(
          googleAuthRuntimeConfig.storageKeys.returnFlag,
          "1",
        );
        window.location.href = authUrl;
        return;
      } else {
        // ── Native flow (unchanged) ─────────
        console.log("Iniciando sesión con Google...");
        await GoogleSignin.hasPlayServices();
        const response = await GoogleSignin.signIn();

        if (isSuccessResponse(response)) {
          const { idToken, user, serverAuthCode } = response.data;
          if (!idToken) {
            setAuthError(AUTHENTICATION_ERROR_MESSAGE);
            return;
          }
          await authenticateWithBackend(
            idToken,
            serverAuthCode ?? undefined,
            user,
            router,
          );
        }
      }
    } catch {
      setAuthError(AUTHENTICATION_ERROR_MESSAGE);
    } finally {
      setIsLoading(false);
    }
  }, [router]);

  return { signIn: handleSignIn, isLoading, authError };
};

/**
 * Parses OAuth redirect return (authorization code flow).
 *
 * Called on LoginScreen mount when Platform.OS === "web".
 * Extracts authorization code from URL query params,
 * validates and consumes the stored state/verifier correlation,
 * authenticates, and cleans the URL.
 */
export async function parseOAuthReturn(
  router: AppRouter,
): Promise<string | null> {
  const isReturn =
    sessionStorage.getItem(googleAuthRuntimeConfig.storageKeys.returnFlag) ===
    "1";

  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");

  if (!code) {
    if (!isReturn) return null;

    sessionStorage.removeItem(googleAuthRuntimeConfig.storageKeys.correlation);
    sessionStorage.removeItem(googleAuthRuntimeConfig.storageKeys.returnFlag);
    window.history.replaceState(null, "", "/");
    return AUTHENTICATION_ERROR_MESSAGE;
  }

  const correlation = consumeWebOAuthCorrelation(
    sessionStorage,
    googleAuthRuntimeConfig.storageKeys.correlation,
    params.get("state"),
  );
  sessionStorage.removeItem(googleAuthRuntimeConfig.storageKeys.returnFlag);
  window.history.replaceState(null, "", "/");

  if ("error" in correlation) {
    return AUTHENTICATION_ERROR_MESSAGE;
  }

  const redirectUri = getGoogleAuthRedirectUri(window.location.origin);

  try {
    await authenticateWithBackend(
      null,
      undefined,
      {},
      router,
      undefined,
      code,
      correlation.codeVerifier,
      redirectUri,
    );
    return null;
  } catch {
    return AUTHENTICATION_ERROR_MESSAGE;
  }
}

export const signOut = async (router: AppRouter) => {
  try {
    // Revocar refresh token en el backend antes de limpiar localmente
    try {
      const refreshToken = await getRefreshToken();
      if (refreshToken) {
        await fetch(`${API_BASE_URL}/logout`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken }),
        });
      }
    } catch {
      // Si falla la revocación, continuar con el logout local
    }

    if (Platform.OS !== "web") {
      await GoogleSignin.signOut();
    }
    await clearSession();

    router.replace("/login");
  } catch (error) {
    console.error("Error al cerrar sesión:", error);
    await clearSession();
    router.replace("/login");
  }
};

export const getAuthHeaders = async () => {
  const token = await getAccessToken();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
};

async function attemptRefresh(): Promise<string> {
  const refreshToken = await getRefreshToken();

  if (!refreshToken) {
    throw new Error("No refresh token");
  }

  const res = await fetch(`${API_BASE_URL}/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  });

  if (!res.ok) throw new Error("Refresh failed");
  const data = await res.json();
  if (!isToken(data?.accessToken)) throw new Error("Invalid refresh response");

  try {
    await persistSession({
      accessToken: data.accessToken,
      refreshToken: isToken(data.refreshToken) ? data.refreshToken : undefined,
    });
  } catch {
    // A partial storage write is not a rejected refresh. The retry reads the
    // current stored token, which may already have been updated successfully.
    console.warn("Could not persist the refreshed session.");
  }

  return data.accessToken;
}

function refreshAccessToken(): Promise<string> {
  if (!refreshInFlight) {
    refreshInFlight = attemptRefresh().finally(() => {
      refreshInFlight = null;
    });
  }

  return refreshInFlight;
}

function expireSession(): Promise<void> {
  if (!sessionExpiryInFlight) {
    sessionExpiryInFlight = clearSession()
      .catch((error: unknown) => {
        console.warn("Error clearing expired session:", error);
      })
      .then(() => {
        emitSessionExpired();
      })
      .finally(() => {
        sessionExpiryInFlight = null;
      });
  }

  return sessionExpiryInFlight;
}

export class SessionExpiredError extends Error {
  constructor() {
    super("SESSION_EXPIRED");
    this.name = "SessionExpiredError";
  }
}

export async function requestWithAuth(input: RequestInfo, init?: RequestInit) {
  if (isSessionExpired()) {
    throw new SessionExpiredError();
  }

  const initialAccessToken = await getAccessToken();
  const headers = {
    ...((init?.headers as Record<string, string>) || {}),
    "Content-Type": "application/json",
    ...(initialAccessToken
      ? { Authorization: `Bearer ${initialAccessToken}` }
      : {}),
  };
  let res = await fetch(input, { ...init, headers });

  if (res.status === 401) {
    try {
      // A delayed response can belong to the token that a concurrent refresh
      // already replaced. Retry it with the current token instead of opening a
      // second refresh flight.
      const currentAccessToken = await getAccessToken();
      if (isSessionExpired() || sessionExpiryInFlight) {
        throw new SessionExpiredError();
      }
      if (!currentAccessToken || currentAccessToken === initialAccessToken) {
        await refreshAccessToken();
      }

      const headers2 = {
        ...((init?.headers as Record<string, string>) || {}),
        ...(await getAuthHeaders()),
      };
      res = await fetch(input, { ...init, headers: headers2 });
    } catch {
      if (!isSessionExpired()) await expireSession();
      throw new SessionExpiredError();
    }
  }

  return res;
}
