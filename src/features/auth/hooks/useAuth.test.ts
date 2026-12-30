import React from "react";
import TestRenderer, { act } from "react-test-renderer";
const mockPlatform = {
  OS: "web",
  select: (specifics: Record<string, unknown>) =>
    specifics.web ?? specifics.default,
};
const mockGoogleSignin = {
  configure: jest.fn(),
  hasPlayServices: jest.fn(),
  signIn: jest.fn(),
};
const mockIsSuccessResponse = jest.fn();

jest.mock("react-native", () => ({ Platform: mockPlatform }));
jest.mock("@react-native-google-signin/google-signin", () => ({
  GoogleSignin: mockGoogleSignin,
  isSuccessResponse: mockIsSuccessResponse,
}));
jest.mock("expo-web-browser", () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock("expo-router", () => ({ useRouter: jest.fn() }));
jest.mock("@/config/api", () => ({ API_BASE_URL: "https://api.test" }));
jest.mock("@/config/auth", () => ({
  buildGoogleAuthUrl: jest.fn(),
  getGoogleAuthRedirectUri: jest.fn(() => "https://app.test/login"),
  googleAuthConfig: { webClientId: "client", scopes: [], iosClientId: "ios" },
  googleAuthRuntimeConfig: {
    storageKeys: { correlation: "correlation", returnFlag: "returnFlag" },
  },
}));
jest.mock("@/features/auth/services/sessionStorage", () => ({
  clearSession: jest.fn(),
  getAccessToken: jest.fn(),
  getRefreshToken: jest.fn(),
  persistSession: jest.fn(),
}));
jest.mock("@/shared/utils/authEvents", () => ({
  emitSessionExpired: jest.fn(),
  isSessionExpired: jest.fn(),
  resetSessionExpired: jest.fn(),
}));
jest.mock("./useAuth.utils", () => ({
  consumeWebOAuthCorrelation: jest.fn(() => ({ codeVerifier: "verifier" })),
  createWebOAuthCorrelation: jest.fn(),
}));

// Require the subject only after its Expo and React Native dependencies are mocked.
// Static imports execute before this file's mock declarations in the test transform.
const {
  parseOAuthReturn,
  requestWithAuth,
  SessionExpiredError,
  useGoogleSignIn,
} = require("./useAuth") as typeof import("./useAuth");
const { clearSession, getAccessToken, getRefreshToken, persistSession } =
  require("@/features/auth/services/sessionStorage") as typeof import("@/features/auth/services/sessionStorage");
const { emitSessionExpired, isSessionExpired } =
  require("@/shared/utils/authEvents") as typeof import("@/shared/utils/authEvents");

const mockClearSession = clearSession as jest.MockedFunction<
  typeof clearSession
>;
const mockGetAccessToken = getAccessToken as jest.MockedFunction<
  typeof getAccessToken
>;
const mockGetRefreshToken = getRefreshToken as jest.MockedFunction<
  typeof getRefreshToken
>;
const mockPersistSession = persistSession as jest.MockedFunction<
  typeof persistSession
>;
const mockEmitSessionExpired = emitSessionExpired as jest.MockedFunction<
  typeof emitSessionExpired
>;
const mockIsSessionExpired = isSessionExpired as jest.MockedFunction<
  typeof isSessionExpired
>;

function response(status: number, body: unknown = {}): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: jest.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("requestWithAuth", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSessionExpired.mockReturnValue(false);
    mockClearSession.mockResolvedValue();
    mockGetRefreshToken.mockResolvedValue("refresh-token");
    mockPersistSession.mockResolvedValue();
  });

  it("shares one refresh and retries every concurrent unauthorized request with the refreshed token", async () => {
    let accessToken = "expired-token";
    mockGetAccessToken.mockImplementation(async () => accessToken);
    mockPersistSession.mockImplementation(async (session) => {
      accessToken = session.accessToken ?? accessToken;
    });
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(200, { accessToken: "fresh-token" }))
      .mockResolvedValue(response(200));
    global.fetch = fetchMock;

    await Promise.all([
      requestWithAuth("https://api.test/cards"),
      requestWithAuth("https://api.test/quotas"),
    ]);

    expect(
      fetchMock.mock.calls.filter(
        ([url]) => url === "https://api.test/refresh",
      ),
    ).toHaveLength(1);
    expect(mockPersistSession).toHaveBeenCalledWith({
      accessToken: "fresh-token",
      refreshToken: undefined,
    });
    expect(fetchMock.mock.calls.slice(-2)).toEqual(
      expect.arrayContaining([
        [
          "https://api.test/cards",
          {
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer fresh-token",
            },
          },
        ],
        [
          "https://api.test/quotas",
          {
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer fresh-token",
            },
          },
        ],
      ]),
    );
    expect(mockClearSession).not.toHaveBeenCalled();
  });

  it("retries a stale old-token 401 after another flight refreshes without starting a second refresh", async () => {
    let accessToken = "expired-token";
    let refreshToken = "refresh-token";
    const delayedOldToken401 = deferred<Response>();
    let cardsRequests = 0;
    let refreshRequests = 0;

    mockGetAccessToken.mockImplementation(async () => accessToken);
    mockGetRefreshToken.mockImplementation(async () => refreshToken);
    mockPersistSession.mockImplementation(async (session) => {
      accessToken = session.accessToken ?? accessToken;
      refreshToken = session.refreshToken ?? refreshToken;
    });
    global.fetch = jest.fn((input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url === "https://api.test/refresh") {
        refreshRequests += 1;
        return Promise.resolve(
          response(200, {
            accessToken: refreshRequests === 1 ? "fresh-token" : "later-token",
            refreshToken:
              refreshRequests === 1
                ? "rotated-refresh-token"
                : "later-refresh-token",
          }),
        );
      }
      if (url === "https://api.test/cards") {
        cardsRequests += 1;
        return cardsRequests === 1
          ? delayedOldToken401.promise
          : Promise.resolve(response(200));
      }
      if (url === "https://api.test/quotas")
        return Promise.resolve(response(401));
      if (url === "https://api.test/transactions")
        return Promise.resolve(response(401));
      return Promise.resolve(response(200));
    });

    const delayedRequest = requestWithAuth("https://api.test/cards");
    await requestWithAuth("https://api.test/quotas");
    delayedOldToken401.resolve(response(401));
    await delayedRequest;

    expect(refreshRequests).toBe(1);
    expect(mockPersistSession).toHaveBeenLastCalledWith({
      accessToken: "fresh-token",
      refreshToken: "rotated-refresh-token",
    });
    expect((global.fetch as jest.Mock).mock.calls).toContainEqual([
      "https://api.test/cards",
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer fresh-token",
        },
      },
    ]);

    await requestWithAuth("https://api.test/transactions");

    expect(refreshRequests).toBe(2);
    expect((global.fetch as jest.Mock).mock.calls).toContainEqual([
      "https://api.test/refresh",
      expect.objectContaining({
        body: JSON.stringify({ refreshToken: "rotated-refresh-token" }),
      }),
    ]);
  });

  it("rejects a late 401 after another request expires the session without retrying anonymously", async () => {
    const lateResponse = deferred<Response>();
    const lateRequestStarted = deferred<void>();
    mockGetAccessToken.mockResolvedValue("expired-token");
    mockClearSession.mockImplementation(async () => {
      mockGetAccessToken.mockResolvedValue(null);
    });
    mockEmitSessionExpired.mockImplementation(() => {
      mockIsSessionExpired.mockReturnValue(true);
    });
    global.fetch = jest.fn((input: Parameters<typeof fetch>[0]) => {
      if (input === "https://api.test/refresh")
        return Promise.resolve(response(401));
      if (input === "https://api.test/quotas") {
        lateRequestStarted.resolve();
        return lateResponse.promise;
      }
      return Promise.resolve(response(401));
    });

    const late = requestWithAuth("https://api.test/quotas");
    await lateRequestStarted.promise;
    await expect(
      requestWithAuth("https://api.test/cards"),
    ).rejects.toBeInstanceOf(SessionExpiredError);
    lateResponse.resolve(response(401));

    await expect(late).rejects.toBeInstanceOf(SessionExpiredError);
    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(mockClearSession).toHaveBeenCalledTimes(1);
    expect(mockEmitSessionExpired).toHaveBeenCalledTimes(1);
  });

  it("retries with the refreshed access token if only the refresh token write fails", async () => {
    let accessToken = "expired-token";
    mockGetAccessToken.mockImplementation(async () => accessToken);
    mockPersistSession.mockImplementationOnce(async (session) => {
      accessToken = session.accessToken ?? accessToken;
      throw new Error("Refresh token write failed");
    });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(
        response(200, {
          accessToken: "fresh-token",
          refreshToken: "rotated-token",
        }),
      )
      .mockResolvedValueOnce(response(200));

    await expect(
      requestWithAuth("https://api.test/cards"),
    ).resolves.toMatchObject({ status: 200 });
    expect(global.fetch).toHaveBeenNthCalledWith(
      3,
      "https://api.test/cards",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer fresh-token",
        }),
      }),
    );
    expect(mockClearSession).not.toHaveBeenCalled();
    expect(mockEmitSessionExpired).not.toHaveBeenCalled();
  });

  it("does not persist a non-string access token returned by refresh", async () => {
    mockGetAccessToken.mockResolvedValue("expired-token");
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(200, { accessToken: 123 }))
      .mockResolvedValueOnce(response(200));

    await expect(
      requestWithAuth("https://api.test/cards"),
    ).rejects.toBeInstanceOf(SessionExpiredError);
    expect(mockPersistSession).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("clears the shared failed session before emitting its expiry event", async () => {
    const cleanup = deferred<void>();
    const clearStarted = deferred<void>();
    const order: string[] = [];
    mockGetAccessToken.mockResolvedValue("expired-token");
    mockClearSession.mockImplementation(async () => {
      order.push("clear-start");
      clearStarted.resolve();
      await cleanup.promise;
      order.push("clear-end");
    });
    mockEmitSessionExpired.mockImplementation(() => order.push("emit"));
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(401));

    const requests = Promise.all([
      requestWithAuth("https://api.test/cards"),
      requestWithAuth("https://api.test/quotas"),
    ]);
    await clearStarted.promise;

    expect(mockClearSession).toHaveBeenCalledTimes(1);
    expect(mockEmitSessionExpired).not.toHaveBeenCalled();

    cleanup.resolve();
    await expect(requests).rejects.toBeInstanceOf(SessionExpiredError);
    expect(order).toEqual(["clear-start", "clear-end", "emit"]);
  });
});

describe("native backend authentication failures", () => {
  afterEach(() => {
    mockPlatform.OS = "web";
  });

  it("surfaces the generic authentication message instead of backend error text", async () => {
    mockPlatform.OS = "ios";
    mockGoogleSignin.hasPlayServices.mockResolvedValue(undefined);
    mockGoogleSignin.signIn.mockResolvedValue({
      data: { idToken: "native-id-token", user: {} },
    });
    mockIsSuccessResponse.mockReturnValue(true);
    global.fetch = jest
      .fn()
      .mockResolvedValue(response(401, { message: "internal backend detail" }));

    let signIn: (() => Promise<void>) | undefined;
    let authError: string | null = null;
    function NativeLoginMessage() {
      const auth = useGoogleSignIn({ replace: jest.fn() } as never);
      signIn = auth.signIn;
      authError = auth.authError;
      return null;
    }

    await act(async () => {
      TestRenderer.create(React.createElement(NativeLoginMessage));
    });
    await act(async () => {
      await signIn?.();
    });

    expect(authError).toBe("No pudimos iniciar sesión. Inténtalo de nuevo.");
    expect(authError).not.toContain("internal backend detail");
  });
});

describe("parseOAuthReturn", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(global, "window", {
      configurable: true,
      value: {
        location: {
          search: "?code=authorization-code",
          origin: "https://app.test",
        },
        history: { replaceState: jest.fn() },
      },
    });
    Object.defineProperty(global, "sessionStorage", {
      configurable: true,
      value: {
        getItem: jest.fn().mockReturnValue("1"),
        removeItem: jest.fn(),
      },
    });
  });

  it.each([{}, { accessToken: 123 }])(
    "rejects a successful OAuth response with an invalid access token (%j)",
    async (body) => {
      const router = { replace: jest.fn() };
      global.fetch = jest.fn().mockResolvedValue(response(200, body));

      await expect(parseOAuthReturn(router as never)).resolves.toBe(
        "No pudimos iniciar sesión. Inténtalo de nuevo.",
      );
      expect(mockPersistSession).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    },
  );

  it("returns a user-facing error when backend authentication rejects a valid OAuth return", async () => {
    global.fetch = jest.fn().mockResolvedValue(response(401, {}));

    await expect(
      parseOAuthReturn({ replace: jest.fn() } as never),
    ).resolves.toBe("No pudimos iniciar sesión. Inténtalo de nuevo.");
  });
});
