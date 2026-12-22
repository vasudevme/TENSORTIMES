import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from "firebase/auth";
import type { User } from "firebase/auth";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FormEvent, ReactNode } from "react";
import {
  Link,
  NavLink,
  Route,
  Routes,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { categories } from "./content";
import type { Article } from "./content";
import { auth, db, firebaseConfigured, requireFirebaseAuth } from "./firebase";
import {
  getAccountErrorMessage,
  getFirebaseErrorMessage,
  getProfileSetupErrorMessage,
} from "./authErrors";
import {
  getNetworkErrorMessage,
  readApiError,
} from "./requestErrors";
import { parseAiOutput } from "./aiOutput";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  getPasswordRequirements,
  meetsPasswordPolicy,
} from "./passwordPolicy";
import { articleFromRss, formatNewsDate } from "./rss";
import type { RssNewsItem } from "./rss";

type ChatSource = {
  id: string;
  label?: string;
  kind?: "rss" | "web";
  title: string;
  url?: string;
};

type ChatMessage = {
  role: "user" | "assistant";
  text: string;
  sources?: ChatSource[];
};

type ChatConversation = {
  id: string;
  title: string;
  messages: ChatMessage[];
  articleId: string | null;
  saved: boolean;
};

type ReadingHistoryEntry = {
  id: string;
  title: string;
  category: string;
  source: string;
  url: string;
  published: string | null;
};

type RssNewsResponse = {
  articles: RssNewsItem[];
  sources: { name: string; status: string; articles?: number; message?: string }[];
  trending_topics: { name: string; count: number }[];
  updated_at: string;
  cache_seconds: number;
  stale?: boolean;
};

type SiteState = {
  user: User | null;
  authReady: boolean;
  rssNews: RssNewsResponse | null;
  newsLoading: boolean;
  newsError: string;
  newsWarning: string;
  interests: string[];
  personalized: boolean;
  theme: ThemePreference;
  readingHistory: ReadingHistoryEntry[];
  readingHistoryLoading: boolean;
  recordReading: (article: RssNewsItem) => Promise<void>;
  savePreferences: (interests: string[], personalized: boolean) => Promise<void>;
  changeTheme: (theme: ThemePreference) => Promise<void>;
  savedIds: string[];
  toggleSaved: (articleId: string) => Promise<void>;
  compareIds: string[];
  setCompareIds: (ids: string[]) => void;
  notify: (message: string) => void;
};

type ThemePreference = "dark" | "system";

const DEFAULT_INTERESTS = [
  "Artificial Intelligence",
  "Cloud Computing",
  "Cybersecurity",
];
const themeStorageKey = "tensortimes.theme";

async function ensureUserProfile(user: User, interests = DEFAULT_INTERESTS) {
  if (!db) throw new Error("Firestore is not configured.");

  const profileRef = doc(db, "users", user.uid);
  const profile = await getDoc(profileRef);
  if (profile.exists()) return;

  await setDoc(profileRef, {
    displayName: user.displayName || "",
    savedArticleIds: [],
    interests,
    personalized: true,
    theme: "dark",
    updatedAt: serverTimestamp(),
  });
}

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "dark" || value === "system";
}

function readLocalTheme(): ThemePreference {
  try {
    const stored = localStorage.getItem(themeStorageKey);
    return isThemePreference(stored) ? stored : "dark";
  } catch {
    return "dark";
  }
}

const SiteContext = createContext<SiteState | null>(null);

function useSite() {
  const value = useContext(SiteContext);
  if (!value) throw new Error("Site context is not available.");
  return value;
}

const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
const localSavedKey = "techpulse.savedArticles";
const DAILY_AI_LIMIT = 10;

async function fetchWithNetworkFeedback(
  input: RequestInfo | URL,
  init: RequestInit,
  operation: string,
): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (
      init.signal?.aborted ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      throw error;
    }
    throw new Error(getNetworkErrorMessage(operation));
  }
}

type AiStreamSource = {
  id: string;
  label?: string;
  kind?: "rss" | "web";
  title: string;
  url?: string;
};

type AiStreamEvent =
  | { type: "meta"; sources: AiStreamSource[]; remaining_today: number }
  | { type: "delta"; text: string }
  | { type: "done" }
  | { type: "error"; message: string };

function NewsImage({ src, alt }: { src: string | null | undefined; alt: string }) {
  if (!src) return null;
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
    />
  );
}

function RssStoryCard({ article }: { article: RssNewsItem }) {
  return (
    <article className="story-card story-card-featured rss-story-card">
      <Link
        className="rss-story-link"
        to={`/article/${article.id}`}
        aria-label={`Read story: ${article.title}`}
      >
        {article.image && (
          <div className="story-image">
            <NewsImage src={article.image} alt={article.title} />
          </div>
        )}
        <div className="story-copy">
          <span className="story-title">{article.title}</span>
          <p className="story-excerpt">
            {article.summary || "Open the publisher’s report for the story summary."}
          </p>
        </div>
      </Link>
    </article>
  );
}

function AiAnswer({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={`ai-answer ${className}`}>
      {parseAiOutput(text).map((block, index) =>
        block.type === "text" ? (
          <p key={`text-${index}`}>{block.content}</p>
        ) : (
          <div className="ai-table-scroll" key={`table-${index}`}>
            <table className="ai-table">
              <thead>
                <tr>
                  {block.headers.map((header, headerIndex) => (
                    <th key={headerIndex} scope="col">{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
    </div>
  );
}

function readLocalSaved(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(localSavedKey) || "[]");
    return Array.isArray(stored)
      ? stored.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function isChatSource(value: unknown): value is ChatSource {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    (value.label === undefined || typeof value.label === "string") &&
    (value.kind === undefined || value.kind === "rss" || value.kind === "web") &&
    (value.url === undefined || typeof value.url === "string")
  );
}

function isChatMessage(value: unknown): value is ChatMessage {
  return (
    isRecord(value) &&
    (value.role === "user" || value.role === "assistant") &&
    typeof value.text === "string" &&
    (value.sources === undefined ||
      (Array.isArray(value.sources) && value.sources.every(isChatSource)))
  );
}

function conversationFromFirestore(
  id: string,
  data: Record<string, unknown>,
): ChatConversation {
  return {
    id,
    title: typeof data.title === "string" ? data.title : "Untitled conversation",
    messages: Array.isArray(data.messages)
      ? data.messages.filter(isChatMessage)
      : [],
    articleId: typeof data.articleId === "string" ? data.articleId : null,
    saved: data.saved === true,
  };
}

function readingHistoryFromFirestore(
  id: string,
  data: Record<string, unknown>,
): ReadingHistoryEntry | null {
  if (
    typeof data.title !== "string" ||
    typeof data.category !== "string" ||
    typeof data.source !== "string" ||
    typeof data.url !== "string"
  ) {
    return null;
  }
  return {
    id,
    title: data.title,
    category: data.category,
    source: data.source,
    url: data.url,
    published: typeof data.published === "string" ? data.published : null,
  };
}

function useConversationHistory(
  user: User | null,
  notify: (message: string) => void,
) {
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!user || !db) {
      setConversations([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const conversationsRef = collection(db, "users", user.uid, "conversations");
    return onSnapshot(
      query(conversationsRef, orderBy("updatedAt", "desc")),
      (snapshot) => {
        setConversations(
          snapshot.docs.map((item) =>
            conversationFromFirestore(item.id, item.data()),
          ),
        );
        setLoading(false);
      },
      () => {
        setLoading(false);
        notify("Chat history could not be loaded. Check Firestore access and rules.");
      },
    );
  }, [user, notify]);

  const createConversation = async (
    title: string,
    articleId: string | null,
    messages: ChatMessage[],
  ) => {
    if (!user || !db) throw new Error("Firestore is not configured.");
    const created = await addDoc(
      collection(db, "users", user.uid, "conversations"),
      {
        title,
        articleId,
        messages,
        saved: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    );
    return created.id;
  };

  const updateConversation = async (
    conversationId: string,
    messages: ChatMessage[],
  ) => {
    if (!user || !db) throw new Error("Firestore is not configured.");
    await setDoc(
      doc(db, "users", user.uid, "conversations", conversationId),
      { messages, updatedAt: serverTimestamp() },
      { merge: true },
    );
  };

  const setConversationSaved = async (
    conversationId: string,
    saved: boolean,
  ) => {
    if (!user || !db) throw new Error("Firestore is not configured.");
    await updateDoc(
      doc(db, "users", user.uid, "conversations", conversationId),
      { saved, updatedAt: serverTimestamp() },
    );
  };

  const deleteConversation = async (conversationId: string) => {
    if (!user || !db) throw new Error("Firestore is not configured.");
    await deleteDoc(
      doc(db, "users", user.uid, "conversations", conversationId),
    );
  };

  return {
    conversations,
    loading,
    createConversation,
    updateConversation,
    setConversationSaved,
    deleteConversation,
  };
}

async function getFirebaseIdToken(user: User, operation: string): Promise<string> {
  try {
    return await user.getIdToken();
  } catch (error) {
    throw new Error(getFirebaseErrorMessage(error, operation));
  }
}

async function requestApi<T>(
  path: string,
  data: unknown,
  user: User | null,
  method: "POST" | "DELETE" = "POST",
): Promise<T> {
  const headers: Record<string, string> = {
  };
  if (data !== undefined) headers["Content-Type"] = "application/json";
  if (user) {
    headers.Authorization = `Bearer ${await getFirebaseIdToken(user, "authorize this request")}`;
  }

  const response = await fetchWithNetworkFeedback(`${API_URL}/api${path}`, {
    method,
    headers,
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  }, "complete your request");
  if (!response.ok) {
    throw new Error(await readApiError(response, "complete your request"));
  }
  const body: unknown = await response.json().catch(() => null);
  if (body === null) {
    throw new Error("The service returned an empty or invalid response. Please try again.");
  }
  return body as T;
}

function isAiStreamSource(value: unknown): value is AiStreamSource {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "title" in value &&
    typeof value.title === "string" &&
    (!("label" in value) || typeof value.label === "string") &&
    (!("kind" in value) || value.kind === "rss" || value.kind === "web") &&
    (!("url" in value) || typeof value.url === "string")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAiStreamEvent(data: string): AiStreamEvent {
  const value: unknown = JSON.parse(data);
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new Error("The AI response contained an invalid stream event.");
  }
  if (
    value.type === "meta" &&
    Array.isArray(value.sources) &&
    value.sources.every(isAiStreamSource) &&
    typeof value.remaining_today === "number"
  ) {
    return {
      type: "meta",
      sources: value.sources,
      remaining_today: value.remaining_today,
    };
  }
  if (value.type === "delta" && typeof value.text === "string") {
    return { type: "delta", text: value.text };
  }
  if (value.type === "done") return { type: "done" };
  if (value.type === "error" && typeof value.message === "string") {
    return { type: "error", message: value.message };
  }
  throw new Error("The AI response contained an invalid stream event.");
}

async function requestAiStream(
  path: string,
  data: unknown,
  user: User,
  onMeta: (event: Extract<AiStreamEvent, { type: "meta" }>) => void,
  onToken: (token: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetchWithNetworkFeedback(`${API_URL}/api${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await getFirebaseIdToken(user, "authorize the AI request")}`,
    },
    body: JSON.stringify(data),
    signal,
  }, "get an AI response");
  if (!response.ok) {
    throw new Error(await readApiError(response, "get an AI response"));
  }
  if (!response.body) throw new Error("The AI response stream is unavailable.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;

  const processFrame = (frame: string) => {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""));
    if (dataLines.length === 0) return;

    const event = parseAiStreamEvent(dataLines.join("\n"));
    if (event.type === "meta") onMeta(event);
    else if (event.type === "delta") onToken(event.text);
    else if (event.type === "error") throw new Error(event.message);
    else completed = true;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) processFrame(buffer);
        if (!completed) throw new Error("The AI response ended before it was complete.");
        return;
      }

      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || "";
      for (const frame of frames) processFrame(frame);
    }
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw error;
    }
    if (error instanceof TypeError) {
      throw new Error(getNetworkErrorMessage("receive the AI response"));
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function requestAiUsage(user: User): Promise<number> {
  const response = await fetchWithNetworkFeedback(`${API_URL}/api/assistant/usage`, {
    headers: {
      Authorization: `Bearer ${await getFirebaseIdToken(user, "load your AI usage")}`,
    },
  }, "load your AI usage");
  if (!response.ok) {
    throw new Error(await readApiError(response, "load your AI usage"));
  }
  const body: unknown = await response.json().catch(() => null);
  if (
    typeof body !== "object" ||
    body === null ||
    !("remaining_today" in body) ||
    typeof body.remaining_today !== "number"
  ) {
    throw new Error("The AI usage response was invalid. Refresh and try again.");
  }
  return body.remaining_today;
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [rssNews, setRssNews] = useState<RssNewsResponse | null>(null);
  const [newsLoading, setNewsLoading] = useState(true);
  const [newsError, setNewsError] = useState("");
  const [newsWarning, setNewsWarning] = useState("");
  const [interests, setInterests] = useState(DEFAULT_INTERESTS);
  const [personalized, setPersonalized] = useState(true);
  const [theme, setTheme] = useState<ThemePreference>(readLocalTheme);
  const [readingHistory, setReadingHistory] = useState<ReadingHistoryEntry[]>([]);
  const [readingHistoryLoading, setReadingHistoryLoading] = useState(false);
  const [savedIds, setSavedIds] = useState<string[]>(readLocalSaved);
  const [compareIds, setCompareIdsState] = useState<string[]>([]);
  const [toast, setToast] = useState("");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (!auth) {
      setAuthReady(true);
      return;
    }
    return onAuthStateChanged(
      auth,
      (nextUser) => {
        setUser(nextUser);
        setAuthReady(true);
      },
      (error) => {
        setAuthReady(true);
        setToast(getFirebaseErrorMessage(error, "check your sign-in status"));
      },
    );
  }, []);

  useEffect(() => {
    let active = true;
    fetchWithNetworkFeedback(`${API_URL}/api/news`, {}, "load the news feed")
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(await readApiError(response, "load the news feed"));
        }
        const body: unknown = await response.json().catch(() => null);
        if (
          typeof body !== "object" ||
          body === null ||
          !("articles" in body) ||
          !Array.isArray(body.articles) ||
          !("sources" in body) ||
          !Array.isArray(body.sources)
        ) {
          throw new Error("The news service returned an invalid response. Please refresh.");
        }
        return body as RssNewsResponse;
      })
      .then((response) => {
        if (!active) return;
        setRssNews(response);
        const unavailableSources = response.sources
          .filter((source) => source.status !== "ok")
          .map((source) => source.name);
        setNewsWarning(
          response.stale
            ? "RSS sources are unavailable; showing the most recently cached stories."
            : unavailableSources.length
              ? `Some RSS sources are unavailable: ${unavailableSources.join(", ")}.`
              : "",
        );
      })
      .catch((cause: unknown) => {
        if (active) {
          setNewsError(
            cause instanceof Error
              ? cause.message
              : "Could not load the news feed. Check your internet connection and try again.",
          );
        }
      })
      .finally(() => {
        if (active) setNewsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!user || !db) {
      if (!user) {
        setSavedIds(readLocalSaved());
        setInterests(DEFAULT_INTERESTS);
        setPersonalized(true);
        setTheme(readLocalTheme());
      }
      return;
    }
    let active = true;
    getDoc(doc(db, "users", user.uid))
      .then((snapshot) => {
        if (!active) return;
        const data = snapshot.data() || {};
        const values = data.savedArticleIds;
        setSavedIds(
          Array.isArray(values)
            ? values.filter((item): item is string => typeof item === "string")
            : [],
        );
        setInterests(
          Array.isArray(data.interests)
            ? normalizeInterests(
                data.interests.filter((item): item is string => typeof item === "string"),
              )
            : DEFAULT_INTERESTS,
        );
        setPersonalized(
          typeof data.personalized === "boolean" ? data.personalized : true,
        );
        const savedTheme = isThemePreference(data.theme) ? data.theme : readLocalTheme();
        setTheme(savedTheme);
      })
      .catch((error: unknown) => {
        if (active) {
          setToast(getFirebaseErrorMessage(error, "load your saved stories"));
        }
      });
    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    if (!user || !db) {
      setReadingHistory([]);
      setReadingHistoryLoading(false);
      return;
    }

    setReadingHistoryLoading(true);
    const historyRef = collection(db, "users", user.uid, "reading_history");
    return onSnapshot(
      query(historyRef, orderBy("lastReadAt", "desc"), limit(50)),
      (snapshot) => {
        setReadingHistory(
          snapshot.docs
            .map((item) => readingHistoryFromFirestore(item.id, item.data()))
            .filter((item): item is ReadingHistoryEntry => item !== null),
        );
        setReadingHistoryLoading(false);
      },
      (error) => {
        setReadingHistoryLoading(false);
        setToast(getFirebaseErrorMessage(error, "load your reading history"));
      },
    );
  }, [user]);

  useEffect(() => {
    if (compareIds.length === 0 && rssNews && rssNews.articles.length >= 2) {
      setCompareIdsState(rssNews.articles.slice(0, 2).map((article) => article.id));
    }
  }, [rssNews, compareIds.length]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 4200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const toggleSaved = async (articleId: string) => {
    const wasSaved = savedIds.includes(articleId);
    const next = wasSaved
      ? savedIds.filter((id) => id !== articleId)
      : [...savedIds, articleId];

    if (user) {
      if (!db) throw new Error("Firestore is not configured.");
      await setDoc(
        doc(db, "users", user.uid),
        {
          savedArticleIds: wasSaved
            ? arrayRemove(articleId)
            : arrayUnion(articleId),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    } else {
      localStorage.setItem(localSavedKey, JSON.stringify(next));
    }
    setSavedIds(next);
  };

  const recordReading = useCallback(async (article: RssNewsItem) => {
    if (!user || !db) return;
    try {
      await setDoc(
        doc(db, "users", user.uid, "reading_history", article.id),
        {
          title: article.title,
          category: article.category,
          source: article.source,
          url: article.url,
          published: article.published,
          lastReadAt: serverTimestamp(),
        },
        { merge: true },
      );
    } catch (error) {
      setToast(getFirebaseErrorMessage(error, "save this story to your reading history"));
    }
  }, [user]);

  const savePreferences = async (
    nextInterests: string[],
    nextPersonalized: boolean,
  ) => {
    if (!user || !db) throw new Error("Sign in and configure Firestore to save preferences.");
    await setDoc(
      doc(db, "users", user.uid),
      {
        interests: nextInterests,
        personalized: nextPersonalized,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    setInterests(nextInterests);
    setPersonalized(nextPersonalized);
  };

  const changeTheme = async (nextTheme: ThemePreference) => {
    const previousTheme = theme;
    setTheme(nextTheme);
    try {
      localStorage.setItem(themeStorageKey, nextTheme);
      if (user && db) {
        await setDoc(
          doc(db, "users", user.uid),
          { theme: nextTheme, updatedAt: serverTimestamp() },
          { merge: true },
        );
      }
    } catch (error) {
      setTheme(previousTheme);
      try {
        localStorage.setItem(themeStorageKey, previousTheme);
      } catch (restoreError) {
        setToast(
          getFirebaseErrorMessage(
            restoreError,
            "restore your previous theme setting; check browser storage permissions",
          ),
        );
        return;
      }
      setToast(getFirebaseErrorMessage(error, "save your theme preference"));
    }
  };

  const setCompareIds = (ids: string[]) =>
    setCompareIdsState([...new Set(ids)].slice(-2));

  const state = useMemo(
    () => ({
      user,
      authReady,
      rssNews,
      newsLoading,
      newsError,
      newsWarning,
      interests,
      personalized,
      theme,
      readingHistory,
      readingHistoryLoading,
      recordReading,
      savePreferences,
      changeTheme,
      savedIds,
      toggleSaved,
      compareIds,
      setCompareIds,
      notify: setToast,
    }),
    [
      user,
      authReady,
      rssNews,
      newsLoading,
      newsError,
      newsWarning,
      interests,
      personalized,
      theme,
      readingHistory,
      readingHistoryLoading,
      recordReading,
      savedIds,
      compareIds,
    ],
  );

  return (
    <SiteContext.Provider value={state}>
      <IntroSplash />
      <Routes>
        <Route path="/" element={<PageLayout><HomePage /></PageLayout>} />
        <Route
          path="/article/:articleId"
          element={<PageLayout><ArticlePage /></PageLayout>}
        />
        <Route
          path="/categories"
          element={<PageLayout><CategoriesPage /></PageLayout>}
        />
        <Route
          path="/assistant"
          element={<PageLayout><AssistantPage /></PageLayout>}
        />
        <Route
          path="/assistant/article/:articleId"
          element={<PageLayout><AssistantPage /></PageLayout>}
        />
        <Route
          path="/search"
          element={<PageLayout><SearchPage /></PageLayout>}
        />
        <Route
          path="/bookmarks"
          element={<PageLayout><LibraryPage /></PageLayout>}
        />
        <Route
          path="/settings"
          element={<PageLayout><SettingsPage /></PageLayout>}
        />
        <Route
          path="/briefing"
          element={<PageLayout><BriefingPage /></PageLayout>}
        />
        <Route
          path="/compare"
          element={<PageLayout><ComparePage /></PageLayout>}
        />
        <Route
          path="/privacy"
          element={<PageLayout><LegalPage kind="privacy" /></PageLayout>}
        />
        <Route
          path="/terms"
          element={<PageLayout><LegalPage kind="terms" /></PageLayout>}
        />
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/register" element={<AuthPage mode="register" />} />
        <Route path="/reset" element={<AuthPage mode="reset" />} />
        <Route path="/reset/sent" element={<AuthPage mode="sent" />} />
        <Route path="*" element={<PageLayout><NotFoundPage /></PageLayout>} />
      </Routes>
      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
          <button
            className="toast-close"
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast("")}
          >
            ×
          </button>
        </div>
      )}
    </SiteContext.Provider>
  );
}

function PageLayout({ children }: { children: ReactNode }) {
  return (
    <div className="site-frame">
      <Header />
      <main className="page-container">{children}</main>
      <footer className="site-footer page-container">
        <span>TENSORTIMES</span>
        <nav className="footer-links" aria-label="Legal">
          <Link to="/privacy">Privacy Policy</Link>
          <Link to="/terms">Terms of Service</Link>
        </nav>
        <span>INDEPENDENT TECHNOLOGY INTELLIGENCE</span>
      </footer>
    </div>
  );
}

function Header() {
  const { user, notify } = useSite();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const navigate = useNavigate();
  const links = [
    { to: "/", label: "Latest", end: true },
    { to: "/categories", label: "Categories" },
    { to: "/assistant", label: "AI Assistant" },
    { to: "/bookmarks", label: "Bookmarks" },
  ];

  const handleSignOut = async () => {
    if (!auth) return;
    try {
      await signOut(auth);
      setProfileOpen(false);
      navigate("/");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "sign out"));
    }
  };

  return (
    <header className="masthead page-container">
      <div className="masthead-row">
        <Link className="brand" to="/" aria-label="Tensortimes home">
          <img className="brand-mark" src="/images/tensortimes-emblem.png" alt="" />
          <span>TENSORTIMES</span>
        </Link>
        <nav className={`primary-nav${menuOpen ? " is-open" : ""}`}>
          {links.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              onClick={() => setMenuOpen(false)}
            >
              {link.label}
            </NavLink>
          ))}
          <Link className="nav-mobile-search" to="/search">
            ⌕&nbsp; Search
          </Link>
        </nav>
        <div className="masthead-tools">
          <Link className="search-link" to="/search">⌕&nbsp; Search</Link>
          <div className="profile-wrap">
            <button
              className="profile-chip"
              type="button"
              aria-expanded={profileOpen}
              onClick={() => setProfileOpen((open) => !open)}
            >
              {user?.displayName
                ? user.displayName.slice(0, 2).toUpperCase()
                : user?.email?.slice(0, 2).toUpperCase() || "GU"} &nbsp;▾
            </button>
            {profileOpen && (
              <div className="profile-menu">
                <div className="profile-name">
                  {user?.displayName || user?.email || "Guest user"}
                </div>
                <Link to="/settings" onClick={() => setProfileOpen(false)}>
                  Account settings
                </Link>
                {user ? (
                  <button type="button" onClick={handleSignOut}>Sign out</button>
                ) : (
                  <Link to="/login" onClick={() => setProfileOpen(false)}>
                    Sign in
                  </Link>
                )}
              </div>
            )}
          </div>
          <button
            className="mobile-menu-button"
            type="button"
            aria-label={menuOpen ? "Close navigation" : "Open navigation"}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? "×" : "☰"}
          </button>
        </div>
      </div>
      <div className="rule" />
    </header>
  );
}

function Eyebrow({ children }: { children: ReactNode }) {
  return <div className="eyebrow">{children}</div>;
}

function Button({
  children,
  onClick,
  kind = "secondary",
  type = "button",
  disabled = false,
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: "primary" | "secondary" | "quiet";
  type?: "button" | "submit";
  disabled?: boolean;
}) {
  return (
    <button
      className={`button button-${kind}`}
      type={type}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function BookmarkButton({
  article,
  compact = false,
}: {
  article: Article;
  compact?: boolean;
}) {
  const { savedIds, toggleSaved, notify } = useSite();
  const isSaved = savedIds.includes(article.id);

  const toggle = async () => {
    try {
      await toggleSaved(article.id);
      notify(isSaved ? "Removed from your reading library." : "Saved to your reading library.");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "update your saved stories"));
    }
  };

  return (
    <Button onClick={toggle}>
      {compact ? (isSaved ? "✓ Saved" : "+") : isSaved ? "✓ Saved" : "+ Bookmark"}
    </Button>
  );
}

function CategoryFilters({
  selected,
  onSelect,
  options = categories,
}: {
  selected: string;
  onSelect: (category: string) => void;
  options?: string[];
}) {
  return (
    <div className="filter-row">
      {["All News", ...options].map((category) => (
        <button
          className={`filter-chip${selected === category ? " selected" : ""}`}
          key={category}
          type="button"
          onClick={() => onSelect(category)}
        >
          {category}
        </button>
      ))}
    </div>
  );
}

const CANONICAL_NEWS_CATEGORIES = [
  "Artificial Intelligence",
  "Cloud Computing",
  "Cybersecurity",
  "Software Development",
  "Robotics",
  "Startups",
  "Science & Space",
  "Consumer Technology",
  "Technology",
];

const INTEREST_CATEGORY_ALIASES: Record<string, string> = {
  ai: "Artificial Intelligence",
  "ai models": "Artificial Intelligence",
  cloud: "Cloud Computing",
  "cloud computing": "Cloud Computing",
  "open source": "Software Development",
  hardware: "Consumer Technology",
};

function normalizeInterests(interests: string[]): string[] {
  return [
    ...new Set(
      interests.map(
        (interest) =>
          INTEREST_CATEGORY_ALIASES[interest.trim().toLowerCase()] || interest.trim(),
      ),
    ),
  ].filter(Boolean);
}

function categoriesForInterests(interests: string[]): Set<string> {
  return new Set(normalizeInterests(interests));
}

function HomePage() {
  const navigate = useNavigate();
  const [category, setCategory] = useState("All News");
  const [query, setQuery] = useState("");
  const {
    user,
    interests,
    personalized,
    rssNews,
    newsError,
    newsWarning,
    newsLoading,
  } = useSite();
  const interestCategories = categoriesForInterests(interests);
  const availableStories = (rssNews?.articles || []).filter(
    (article) =>
      !user ||
      !personalized ||
      interestCategories.has(article.category),
  );
  const rssStories = availableStories.filter(
    (article) => category === "All News" || article.category === category,
  );
  const topicOptions = [...new Set(availableStories.map((article) => article.category))].sort();
  useEffect(() => {
    if (category !== "All News" && !newsLoading && !topicOptions.includes(category)) {
      setCategory("All News");
    }
  }, [category, newsLoading, topicOptions]);
  const leadStory = rssStories[0];
  const editionDate = new Date().toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const runSearch = (event: FormEvent) => {
    event.preventDefault();
    navigate(`/search?q=${encodeURIComponent(query)}`);
  };

  return (
    <div className="home-page">
      <section className="front-page-heading">
        <div className="edition-row">
          <Eyebrow>● &nbsp; LATEST EDITION</Eyebrow>
          <span className="metadata">{editionDate}</span>
        </div>
        <h1 className="edition-title">Technology, reported at its source.</h1>
        <div className="edition-subrow">
          <p>
            The latest technology headlines from independent publishers, with links to the original reporting.
          </p>
          <form className="search-inline" onSubmit={runSearch}>
            <label className="sr-only" htmlFor="home-search">
              Search articles, companies, and topics
            </label>
            <input
              id="home-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="⌕  Search articles, companies, topics"
            />
            <button type="submit" aria-label="Search">⌕</button>
          </form>
        </div>
        <div className="metadata">
          {newsLoading
            ? "FETCHING RSS FEEDS…"
            : `${rssStories.length} LIVE RSS STORIES`}
        </div>
      </section>

      {newsLoading && !leadStory && <LeadStorySkeleton />}
      {leadStory && (
        <section className="lead-section">
        <div className="section-rule-heading">
          <Eyebrow>01 / LATEST FROM THE FEEDS</Eyebrow>
        </div>
        <Link
          to={`/article/${leadStory.id}`}
          className={`lead-story rss-lead-story${leadStory.image ? " has-image" : ""}`}
          aria-label={`Read story: ${leadStory.title}`}
        >
          {leadStory.image && (
            <div className="lead-image">
              <NewsImage src={leadStory.image} alt={leadStory.title} />
            </div>
          )}
          <div className="lead-copy">
            <span className="lead-title">
              {leadStory.title}
            </span>
            <p className="lead-excerpt">
              {leadStory.summary || "Open the publisher’s report for the story summary."}
            </p>
          </div>
        </Link>
        </section>
      )}

      <section className="latest-section">
        <div className="section-title-row">
          <h2 className="section-title">Latest headlines</h2>
          <Eyebrow>02 / NEWS DESK</Eyebrow>
        </div>
        <CategoryFilters selected={category} onSelect={setCategory} options={topicOptions} />
        <div className="home-columns">
          <div className="story-area">
            {newsLoading && <StoryGridSkeleton count={6} />}
            {newsError && <p className="inline-notice">News feeds could not be loaded: {newsError}</p>}
            {newsWarning && <p className="inline-notice">{newsWarning}</p>}
            {!newsLoading && !newsError && rssStories.length === 0 && (
              <p className="inline-notice">
                {user && personalized
                  ? "No current stories match your interests. Update your news preferences or disable the personalized feed in Settings."
                  : "No stories are available for this topic from the configured RSS feeds."}
              </p>
            )}
            <div className="story-grid">
              {rssStories.slice(leadStory ? 1 : 0, 7).map((article) => (
                <RssStoryCard article={article} key={article.id} />
              ))}
            </div>
          </div>
          <aside className="reference-rail">
            <div className="rail-card daily-brief">
              <Eyebrow>01 / LATEST STORIES</Eyebrow>
              <h3>From today’s feeds</h3>
              {rssStories.slice(0, 3).map((article, index) => (
                <Link className="rail-list-row" to={`/article/${article.id}`} key={article.id}>
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  {article.title}
                </Link>
              ))}
              <Link className="button button-secondary" to="/briefing">
                Open RSS briefing ↗
              </Link>
            </div>
            <div className="rail-card trending-card">
              <Eyebrow>02 / TOP FEED CATEGORIES</Eyebrow>
              {(rssNews?.trending_topics || []).map(
                (topic, index) => (
                  <Link
                    className="trend-row"
                    key={topic.name}
                    to={`/categories?topic=${encodeURIComponent(topic.name)}`}
                  >
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    {topic.name} · {topic.count}
                  </Link>
                ),
              )}
            </div>
          </aside>
        </div>
      </section>
    </div>
  );
}

function ArticlePage() {
  const { articleId } = useParams();
  const { rssNews, newsLoading, setCompareIds, recordReading } = useSite();
  const navigate = useNavigate();
  const article = rssNews?.articles.find((item) => item.id === articleId);
  const related = (rssNews?.articles || [])
    .filter((item) => item.id !== articleId)
    .slice(0, 2);
  const [reportOpen, setReportOpen] = useState(false);
  const [shareMessage, setShareMessage] = useState("");

  useEffect(() => {
    if (article) void recordReading(article);
  }, [article, recordReading]);

  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setShareMessage("Link copied");
    } catch {
      setShareMessage("Copy the story URL from your browser");
    }
    window.setTimeout(() => setShareMessage(""), 2800);
  };

  const compareStories = (otherId = related[0]?.id) => {
    if (!article || !otherId) return;
    setCompareIds([article.id, otherId]);
    navigate("/compare");
  };

  if (!article) {
    return (
      <article className="article-page">
        <Link className="back-link" to="/">← Back to latest</Link>
        <h1 className="article-title">{newsLoading ? "Loading story…" : "Story no longer available"}</h1>
        {!newsLoading && (
          <p className="article-deck">
            This RSS item may have expired from its publisher’s feed. Return to the live headlines to choose another story.
          </p>
        )}
      </article>
    );
  }

  const savedArticle = articleFromRss(article);
  return (
    <article className="article-page">
      <Link className="back-link" to="/">← Back to latest</Link>
      <div className="article-category">
        <Eyebrow>{article.category} &nbsp; / &nbsp; RSS STORY</Eyebrow>
      </div>
      <h1 className="article-title">{article.title}</h1>
      <p className="article-deck">{article.summary || "Open the publisher’s original report for the full story."}</p>
      <div className="article-toolbar">
        <div className="metadata">
          {article.source}&nbsp; · &nbsp;{formatNewsDate(article.published)}&nbsp; · &nbsp;RSS
        </div>
        <div className="toolbar-actions">
          <BookmarkButton article={savedArticle} />
          <Button onClick={share}>Share ↗</Button>
          <Button kind="primary" onClick={() => navigate(`/assistant/article/${article.id}`)}>
            Discuss with AI ↗
          </Button>
        </div>
      </div>
      {shareMessage && <div className="inline-notice">{shareMessage}</div>}
      {article.image && (
        <figure className="article-hero-image">
          <NewsImage src={article.image} alt={article.title} />
          <figcaption>IMAGE FROM {article.source.toUpperCase()}</figcaption>
        </figure>
      )}
      <div className="article-content-grid">
        <div className="article-body">
          <section className="article-section">
            <Eyebrow>STORY DETAILS</Eyebrow>
            <h2>From the publisher’s feed</h2>
            {(() => {
              const allBlocks = article.content?.length
                ? article.content
                : article.summary
                  ? [article.summary]
                  : [];
              const metaPattern = /^([A-Za-z][A-Za-z0-9 &/'-]{1,32}):\s+(.+)$/;
              const narrative: string[] = [];
              const metadataRows: { label: string; value: string }[] = [];
              for (const block of allBlocks) {
                const match = block.length < 180 ? metaPattern.exec(block) : null;
                if (match) {
                  metadataRows.push({ label: match[1], value: match[2] });
                } else {
                  narrative.push(block);
                }
              }
              if (narrative.length === 0 && metadataRows.length === 0) {
                return <p>This publisher’s RSS feed did not include a summary.</p>;
              }
              return (
                <>
                  {narrative.length > 0 && (
                    <div className="article-prose">
                      {narrative.map((paragraph, index) => (
                        <p key={index}>{paragraph}</p>
                      ))}
                    </div>
                  )}
                  {metadataRows.length > 0 && (
                    <dl className="article-meta-list">
                      {metadataRows.map((row, index) => (
                        <div className="article-meta-row" key={index}>
                          <dt>{row.label}</dt>
                          <dd>{row.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </>
              );
            })()}
            <p className="article-source-note">
              Tensortimes displays the headline and feed-provided report. Open the publisher’s website for any additional coverage or media.
            </p>
          </section>
          <div className="source-button-row">
            <a className="button button-secondary" href={article.url} target="_blank" rel="noopener noreferrer">
              Open {article.source} ↗
            </a>
          </div>
          <div className="metadata article-tags">ORIGINAL REPORT &nbsp; / &nbsp; {article.source.toUpperCase()}</div>
        </div>
        <aside className="rail-card ai-summary">
          <Eyebrow>RSS SUMMARY</Eyebrow>
          <div className="metadata summary-label">THE STORY IN BRIEF</div>
          {article.summary
            ? <ul><li>{article.summary}</li></ul>
            : <p className="muted-copy">The feed did not provide a story summary.</p>}
          <Button onClick={() => setReportOpen(true)}>Report incorrect information</Button>
        </aside>
      </div>
      <section className="related-stories">
        <h2 className="section-title">More live stories</h2>
        <div className="story-grid">
          {related.map((item) => (
            <article className="related-card" key={item.id}>
              {item.image && (
                <Link className="story-image" to={`/article/${item.id}`} aria-label={`Read ${item.title}`}>
                  <NewsImage src={item.image} alt={item.title} />
                </Link>
              )}
              <div className="related-copy">
                <Eyebrow>{item.category} &nbsp; · &nbsp; {item.source}</Eyebrow>
                <Link className="story-title" to={`/article/${item.id}`}>{item.title}</Link>
                <Button onClick={() => compareStories(item.id)}>+ Select for comparison</Button>
              </div>
            </article>
          ))}
        </div>
        {related[0] && (
          <Button kind="primary" onClick={() => compareStories(related[0].id)}>
            Compare selected stories ↗
          </Button>
        )}
      </section>
      {reportOpen && <ReportDialog articleId={article.id} onClose={() => setReportOpen(false)} />}
    </article>
  );
}

function ReportDialog({
  articleId,
  onClose,
}: {
  articleId: string;
  onClose: () => void;
}) {
  const { user, notify } = useSite();
  const [reason, setReason] = useState("Factual error");
  const [details, setDetails] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!user) {
      notify("Sign in to send an editorial report.");
      return;
    }
    setSubmitting(true);
    try {
      await requestApi("/reports", { article_id: articleId, reason, details }, user);
      notify("Thank you. Your report has been received.");
      onClose();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not submit the report.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="report-heading">
        <button className="modal-x" type="button" aria-label="Close dialog" onClick={onClose}>×</button>
        <Eyebrow>EDITORIAL DESK</Eyebrow>
        <h2 id="report-heading">Report this story</h2>
        <p className="muted-copy">Tell us what needs another look. Reports are reviewed by the editorial team.</p>
        <form className="stack-form" onSubmit={submit}>
          <label>
            Reason
            <select value={reason} onChange={(event) => setReason(event.target.value)}>
              <option>Factual error</option>
              <option>Outdated information</option>
              <option>Source or attribution issue</option>
              <option>Other</option>
            </select>
          </label>
          <label>
            Details <span className="muted-copy">(optional)</span>
            <textarea maxLength={1500} value={details} onChange={(event) => setDetails(event.target.value)} />
          </label>
          <div className="modal-actions">
            <Button onClick={onClose}>Cancel</Button>
            <Button kind="primary" type="submit" disabled={submitting}>
              {submitting ? "Sending…" : "Send report ↗"}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

function CategoriesPage() {
  const navigate = useNavigate();
  const { rssNews, newsLoading, newsError, newsWarning } = useSite();
  const [searchParams] = useSearchParams();
  const initialTopic = searchParams.get("topic");
  const [category, setCategory] = useState(
    initialTopic || "All News",
  );
  const [query, setQuery] = useState("");
  const newsItems = rssNews?.articles || [];
  const topicOptions = [...new Set(newsItems.map((article) => article.category))].sort();
  const filtered = newsItems.filter(
    (article) => category === "All News" || article.category === category,
  );

  return (
    <div className="topics-page">
      <div className="topics-intro">
        <div>
          <Eyebrow>● &nbsp; LIVE RSS FEEDS</Eyebrow>
          <h1 className="display-title">Explore by topic.</h1>
          <p className="page-description">
            Browse current headlines from the configured technology publishers.
          </p>
          <div className="metadata">{newsItems.length} LIVE RSS STORIES</div>
        </div>
        <form
          className="search-inline"
          onSubmit={(event) => {
            event.preventDefault();
            navigate(`/search?q=${encodeURIComponent(query)}`);
          }}
        >
          <input
            aria-label="Search articles, companies, topics"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="⌕  Search articles, companies, topics"
          />
          <button type="submit" aria-label="Search">⌕</button>
        </form>
      </div>
      <div className="section-title-row">
        <h2 className="section-title">Latest across topics</h2>
        <Eyebrow>02 / NEWS DESK</Eyebrow>
      </div>
      <CategoryFilters selected={category} onSelect={setCategory} options={topicOptions} />
      <div className="home-columns">
        <div className="story-area">
          {newsLoading && <StoryGridSkeleton count={6} />}
          {newsError && <p className="inline-notice">News feeds could not be loaded: {newsError}</p>}
          {newsWarning && <p className="inline-notice">{newsWarning}</p>}
          <div className="story-grid">
            {!newsLoading && filtered.map((article) => <RssStoryCard article={article} key={article.id} />)}
          </div>
          {!newsLoading && !newsError && filtered.length === 0 && (
            <p className="empty-copy">No current RSS stories match this topic.</p>
          )}
        </div>
        <aside className="reference-rail">
          <div className="rail-card daily-brief">
            <Eyebrow>01 / LIVE SOURCES</Eyebrow>
            <h3>RSS publisher status</h3>
            {(rssNews?.sources || []).map((source) => (
              <div className="rail-list-row" key={source.name}>
                <span>{source.status === "ok" ? "●" : "!"}</span>
                {source.name}: {source.status}
              </div>
            ))}
            <Link className="button button-secondary" to="/briefing">Open daily briefing ↗</Link>
          </div>
          <div className="rail-card trending-card">
            <Eyebrow>02 / TOP FEED CATEGORIES</Eyebrow>
            {(rssNews?.trending_topics || []).map((topic, index) => (
              <Link
                className="trend-row"
                key={topic.name}
                to={`/search?q=${encodeURIComponent(topic.name)}`}
              >
                <span>{String(index + 1).padStart(2, "0")}</span>
                {topic.name} · {topic.count}
              </Link>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}

function AssistantPage() {
  const { user, authReady, rssNews, notify } = useSite();
  const { articleId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedConversationId = searchParams.get("conversation");
  const {
    conversations,
    loading: historyLoading,
    createConversation,
    updateConversation,
    setConversationSaved,
    deleteConversation,
  } = useConversationHistory(user, notify);
  const article = rssNews?.articles.find((item) => item.id === articleId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messagesRef = useRef<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [historyFilter, setHistoryFilter] = useState("");
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [remaining, setRemaining] = useState(10);
  const [quotaLoading, setQuotaLoading] = useState(true);
  const [clearOpen, setClearOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const openedRequestedConversation = useRef<string | null>(null);

  const replaceMessages = (next: ChatMessage[]) => {
    messagesRef.current = next;
    setMessages(next);
  };

  const updateMessages = (
    update: (current: ChatMessage[]) => ChatMessage[],
  ) => replaceMessages(update(messagesRef.current));

  const openConversation = (conversation: ChatConversation) => {
    setActiveConversationId(conversation.id);
    replaceMessages(conversation.messages);
    setPrompt("");
    navigate(
      conversation.articleId
        ? `/assistant/article/${conversation.articleId}`
        : "/assistant",
    );
  };

  const startNewConversation = () => {
    setActiveConversationId(null);
    replaceMessages([]);
    setPrompt("");
    navigate("/assistant");
  };

  const activeConversation = conversations.find(
    (conversation) => conversation.id === activeConversationId,
  );
  const search = historyFilter.trim().toLowerCase();
  const visibleConversations = conversations.filter((conversation) =>
    !search ||
    `${conversation.title} ${conversation.messages.map((message) => message.text).join(" ")}`
      .toLowerCase()
      .includes(search),
  );
  const recentConversations = visibleConversations.filter(
    (conversation) => !conversation.saved,
  );
  const savedConversations = visibleConversations.filter(
    (conversation) => conversation.saved,
  );
  const renderConversation = (conversation: ChatConversation) => (
    <button
      type="button"
      className={`conversation-link${conversation.id === activeConversationId ? " active" : ""}`}
      key={conversation.id}
      disabled={loading}
      aria-current={conversation.id === activeConversationId ? "true" : undefined}
      onClick={() => openConversation(conversation)}
    >
      <span>{conversation.title}</span>
      <span className="conversation-link-meta">
        {conversation.messages.length} messages
      </span>
    </button>
  );

  useEffect(() => {
    activeRequest.current?.abort();
    setActiveConversationId(null);
    replaceMessages([]);
  }, [user?.uid]);

  useEffect(() => {
    if (!requestedConversationId) {
      openedRequestedConversation.current = null;
      return;
    }
    if (historyLoading || openedRequestedConversation.current === requestedConversationId) {
      return;
    }
    const conversation = conversations.find(
      (item) => item.id === requestedConversationId,
    );
    if (conversation) {
      openedRequestedConversation.current = requestedConversationId;
      openConversation(conversation);
    }
  }, [requestedConversationId, conversations, historyLoading]);

  useEffect(() => {
    let active = true;
    if (!user) {
      setRemaining(DAILY_AI_LIMIT);
      setQuotaLoading(false);
      return () => {
        active = false;
      };
    }
    setQuotaLoading(true);
    requestAiUsage(user)
      .then((value) => {
        if (active) setRemaining(value);
      })
      .catch((error: unknown) => {
        if (active) {
          notify(
            error instanceof Error
              ? error.message
              : "Today's AI usage could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (active) setQuotaLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user, notify]);

  useEffect(() => () => activeRequest.current?.abort(), []);

  const send = async (value: string) => {
    const clean = value.trim();
    if (!clean || loading) return;
    if (quotaLoading) return;
    if (remaining === 0) {
      notify(`You have reached today's limit of ${DAILY_AI_LIMIT} AI requests.`);
      return;
    }
    if (!user) {
      notify("Sign in to use the research assistant.");
      return;
    }
    if (!user.emailVerified) {
      notify("Verify your email address before using AI features.");
      return;
    }
    if (!db) {
      notify("Firestore is not configured. Chat history cannot be saved.");
      return;
    }
    const controller = new AbortController();
    activeRequest.current = controller;
    setPrompt("");
    const nextMessages = [
      ...messagesRef.current,
      { role: "user", text: clean },
      { role: "assistant", text: "" },
    ] satisfies ChatMessage[];
    replaceMessages(nextMessages);
    setLoading(true);
    let conversationId = activeConversationId;
    try {
      if (conversationId) {
        await updateConversation(conversationId, nextMessages);
      } else {
        conversationId = await createConversation(
          clean.slice(0, 100),
          article?.id || null,
          nextMessages,
        );
        setActiveConversationId(conversationId);
      }
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "save this message to chat history"));
    }
    try {
      await requestAiStream(
        "/assistant/ask/stream",
        { prompt: clean, article_id: article?.id || null },
        user,
        (event) => {
          setRemaining(event.remaining_today);
          updateMessages((items) => {
            const last = items.at(-1);
            if (last?.role !== "assistant") return items;
            return [
              ...items.slice(0, -1),
              { ...last, sources: event.sources },
            ];
          });
        },
        (token) => {
          updateMessages((items) => {
            const last = items.at(-1);
            if (last?.role !== "assistant") return items;
            return [
              ...items.slice(0, -1),
              { ...last, text: last.text + token },
            ];
          });
        },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        const message =
          error instanceof TypeError
            ? getNetworkErrorMessage("get an AI response")
            : error instanceof Error
              ? error.message
              : "The assistant could not answer. Please try again.";
        updateMessages((items) => {
          const last = items.at(-1);
          if (last?.role !== "assistant") {
            return [...items, { role: "assistant", text: message }];
          }
          return [
            ...items.slice(0, -1),
            { ...last, text: `${last.text}${last.text ? "\n\n" : ""}${message}` },
          ];
        });
      }
    } finally {
      if (conversationId) {
        try {
          await updateConversation(conversationId, messagesRef.current);
        } catch (error) {
          notify(getFirebaseErrorMessage(error, "save the latest assistant reply"));
        }
      }
      if (activeRequest.current === controller) activeRequest.current = null;
      setLoading(false);
    }
  };

  const toggleActiveConversationSaved = async () => {
    if (!activeConversationId) return;
    try {
      await setConversationSaved(
        activeConversationId,
        !activeConversation?.saved,
      );
      notify(activeConversation?.saved ? "Conversation removed from saved." : "Conversation saved.");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "update the saved conversation"));
    }
  };

  const clearCurrentConversation = async () => {
    if (activeConversationId) {
      try {
        await deleteConversation(activeConversationId);
      } catch (error) {
        notify(getFirebaseErrorMessage(error, "delete this conversation"));
        return;
      }
    }
    setActiveConversationId(null);
    replaceMessages([]);
    setClearOpen(false);
    navigate("/assistant");
  };

  const suggestions = article
    ? [
        `Summarize this report: ${article.title}`,
        "What key details does the feed summary leave out?",
        "What should readers verify in the original report?",
      ]
    : (rssNews?.articles || []).slice(0, 5).map(
        (item) => `Summarize this report: ${item.title}`,
      );

  return (
    <div className="assistant-layout">
      <aside className="conversation-index">
        <Eyebrow>RESEARCH DESK</Eyebrow>
        <Button kind="primary" onClick={startNewConversation} disabled={loading}>
          + New conversation
        </Button>
        <input
          aria-label="Search conversations"
          placeholder="⌕  Search conversations"
          value={historyFilter}
          onChange={(event) => setHistoryFilter(event.target.value)}
        />
        <div className="rule" />
        <Eyebrow>RECENT CONVERSATIONS</Eyebrow>
        {!authReady ? (
          <p className="muted-copy">Checking Firebase sign-in…</p>
        ) : !user ? (
          <p className="muted-copy">Sign in to sync your conversation history.</p>
        ) : historyLoading ? (
          <p className="muted-copy">Loading recent conversations…</p>
        ) : recentConversations.length ? (
          <div className="conversation-list">{recentConversations.map(renderConversation)}</div>
        ) : (
          <p className="muted-copy">No recent conversations yet.</p>
        )}
        <div className="rule" />
        <Eyebrow>SAVED CONVERSATIONS</Eyebrow>
        {!authReady ? (
          <p className="muted-copy">Checking Firebase sign-in…</p>
        ) : !user ? (
          <p className="muted-copy">Sign in to see saved conversations.</p>
        ) : historyLoading ? (
          <p className="muted-copy">Loading saved conversations…</p>
        ) : savedConversations.length ? (
          <div className="conversation-list">{savedConversations.map(renderConversation)}</div>
        ) : (
          <p className="muted-copy">Save a conversation to find it here.</p>
        )}
        <div className="rule" />
        <div className="metadata">AI USAGE &nbsp; · &nbsp; {remaining} OF 10 LEFT</div>
      </aside>
      <section className="research-panel">
        <div className="research-panel-top">
          <Eyebrow>{article ? "RESEARCH / ARTICLE DISCUSSION" : "RESEARCH / NEW SESSION"}</Eyebrow>
          {messages.length > 0 && (
            <Button onClick={() => setClearOpen(true)} disabled={loading}>
              Clear conversation
            </Button>
          )}
        </div>
        <div className="rule" />
        {article ? (
          <div className="attached-article">
            <Eyebrow>ATTACHED RSS STORY &nbsp; / &nbsp; {article.source}</Eyebrow>
            <Link to={`/article/${article.id}`} className="attached-title">{article.title}</Link>
            <div className="metadata">{formatNewsDate(article.published)} &nbsp; · &nbsp; VIEW ORIGINAL ↗</div>
          </div>
        ) : (
          <>
            <h1 className="research-title">Understand what’s happening.</h1>
            <p className="page-description">Ask questions. Explore developments. Connect the dots.</p>
            <Eyebrow>START WITH A QUESTION</Eyebrow>
            {messages.length === 0 && (
              <div className="prompt-list">
                {suggestions.map((suggestion, index) => (
                  <button
                    type="button"
                    key={suggestion}
                    disabled={loading || quotaLoading || remaining === 0}
                    onClick={() => void send(suggestion)}
                  >
                    <span className="prompt-number">{String(index + 1).padStart(2, "0")}</span>
                    <span>{suggestion}</span><span className="prompt-arrow">↗</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {messages.length > 0 && (
          <div className="chat-transcript" aria-live="polite">
            {messages.map((message, index) => (
              <article className={`chat-message chat-${message.role}`} key={`${message.role}-${index}`}>
                <Eyebrow>{message.role === "user" ? "YOU" : "TENSORTIMES RESEARCH"}</Eyebrow>
                {message.role === "assistant" ? (
                  <AiAnswer text={message.text || "Waiting for response…"} />
                ) : (
                  <p>{message.text}</p>
                )}
                {message.sources && message.sources.length > 0 && (
                  <div className="citation-box">
                    <Eyebrow>01 / SOURCE</Eyebrow>
                    {message.sources.map((source, sourceIndex) => (
                      <a
                        key={source.id}
                        href={source.url || `/article/${source.id}`}
                        target={source.url ? "_blank" : undefined}
                        rel={source.url ? "noopener noreferrer" : undefined}
                      >
                        [{source.label || `${source.kind === "web" ? "WEB" : "RSS"} ${sourceIndex + 1}`}] {source.title} ↗
                      </a>
                    ))}
                  </div>
                )}
                {message.role === "assistant" && message.text && (
                  <div className="chat-actions">
                    <Button onClick={() => navigator.clipboard.writeText(message.text).then(() => notify("Answer copied."), () => notify("Could not copy the answer."))}>Copy</Button>
                    <Button onClick={() => void send(messages.filter((entry) => entry.role === "user").at(-1)?.text || "")}>Regenerate</Button>
                    <Button
                      onClick={() => void toggleActiveConversationSaved()}
                      disabled={!activeConversationId}
                    >
                      {activeConversation?.saved ? "Unsave" : "Save"}
                    </Button>
                    {article && <Button onClick={() => setReportOpen(true)}>Report</Button>}
                  </div>
                )}
              </article>
            ))}
            {loading && <div className="loading-line">TENSORTIMES RESEARCH IS THINKING…</div>}
          </div>
        )}
        {user && !user.emailVerified && <EmailVerificationGate />}
        {messages.length === 0 && !article && !user && (
          <div className="research-signin-note">
            AI answers use current RSS headlines and summaries as source material. Sign in to ask a question.
          </div>
        )}
        <form className="assistant-input" onSubmit={(event) => {
          event.preventDefault();
          void send(prompt);
        }}>
          <input
            aria-label={article ? "Ask about this story" : "Ask about technology news"}
            maxLength={2000}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={article ? "Ask about this story…" : "Ask about technology news…"}
            disabled={Boolean(user && !user.emailVerified)}
          />
          <Button
            kind="primary"
            type="submit"
            disabled={loading || quotaLoading || remaining === 0 || !prompt.trim() || Boolean(user && !user.emailVerified)}
          >
            {loading ? "…" : "Send ↑"}
          </Button>
        </form>
        <div className="metadata assistant-disclaimer">
          AI can make mistakes. Verify important claims with the cited sources.
        </div>
      </section>
      {clearOpen && (
        <div className="modal-backdrop" role="presentation">
          <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="clear-heading">
            <Eyebrow>RESEARCH DESK</Eyebrow>
            <h2 id="clear-heading">Clear this conversation?</h2>
            <p className="muted-copy">
              This permanently deletes the conversation and its messages from your history.
            </p>
            <div className="modal-actions">
              <Button onClick={() => setClearOpen(false)}>Keep conversation</Button>
              <Button
                kind="primary"
                onClick={() => void clearCurrentConversation()}
                disabled={loading}
              >
                Clear conversation
              </Button>
            </div>
          </section>
        </div>
      )}
      {reportOpen && article && (
        <ReportDialog
          articleId={article.id}
          onClose={() => setReportOpen(false)}
        />
      )}
    </div>
  );
}

type SearchHit = {
  type: string;
  title: string;
  description: string;
  href: string;
  external?: boolean;
  publishedAt?: string | null;
};

function SearchPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState(searchParams.get("q") || "");
  const [kind, setKind] = useState("All results");
  const [sort, setSort] = useState("Relevance");
  const { user, rssNews, newsError, newsWarning, notify } = useSite();
  const { conversations } = useConversationHistory(user, notify);
  const term = query.trim().toLowerCase();
  const matches = (text: string) => !term || text.toLowerCase().includes(term);
  const articleHits: SearchHit[] = (rssNews?.articles || [])
    .filter((article) =>
      matches(`${article.title} ${article.category} ${article.summary} ${article.source}`),
    )
    .map((article) => ({
      type: article.category.toUpperCase(),
      title: article.title,
      description: `${article.source} · ${formatNewsDate(article.published)} · RSS`,
      href: article.url,
      external: true,
      publishedAt: article.published,
    }));
  const topics = [...new Set((rssNews?.articles || []).map((article) => article.category))];
  const topicHits: SearchHit[] = topics
    .filter((topic) => term && matches(topic))
    .map((topic) => ({
      type: "TOPIC",
      title: topic,
      description: `${(rssNews?.articles || []).filter((article) => article.category === topic).length} current RSS stories`,
      href: `/categories?topic=${encodeURIComponent(topic)}`,
    }));
  const conversationHits: SearchHit[] = conversations
    .filter((conversation) =>
      matches(
        `${conversation.title} ${conversation.messages.map((message) => message.text).join(" ")}`,
      ),
    )
    .map((conversation) => ({
      type: "CONVERSATION",
      title: conversation.title,
      description:
        conversation.messages.find((message) => message.role === "user")?.text ||
        "Saved research conversation",
      href: `/assistant?conversation=${encodeURIComponent(conversation.id)}`,
    }));
  const allHits = [...articleHits, ...topicHits, ...conversationHits];
  const hits =
    kind === "Articles"
      ? articleHits
      : kind === "Topics"
        ? topicHits
        : kind === "Conversations"
          ? conversationHits
          : ["Companies", "AI models"].includes(kind)
          ? []
          : allHits;
  const sortedHits =
    sort === "Newest"
      ? [...hits].sort((a, b) => (b.publishedAt || "").localeCompare(a.publishedAt || ""))
      : sort === "Oldest"
        ? [...hits].sort((a, b) => (a.publishedAt || "").localeCompare(b.publishedAt || ""))
        : hits;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSearchParams(query ? { q: query } : {});
  };

  return (
    <div className="search-page">
      <Eyebrow>01 / DISCOVERY</Eyebrow>
      <h1 className="display-title">Search the intelligence desk</h1>
    <p className="page-description">Search current headlines and summaries collected from RSS publishers.</p>
      <form className="search-bar-large" onSubmit={submit}>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search Tensortimes"
          aria-label="Search Tensortimes"
        />
        <Button kind="primary" type="submit">Search ↵</Button>
      </form>
      <div className="search-filter-row">
        {["All results", "Articles", "Companies", "AI models", "Topics", "Conversations"].map((item) => (
          <button
            type="button"
            className={`filter-chip${kind === item ? " selected" : ""}`}
            onClick={() => setKind(item)}
            key={item}
          >
            {item}
          </button>
        ))}
      </div>
      <div className="search-summary">
        <span className="metadata">{hits.length} MATCHES &nbsp; / &nbsp; {query || "ALL TECHNOLOGY"}</span>
        <div className="search-sort">
          <label htmlFor="sort-results">Sort:</label>
          <select id="sort-results" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option>Relevance</option>
            <option>Newest</option>
            <option>Oldest</option>
          </select>
        </div>
      </div>
      {newsError && (
        <p className="inline-notice">
          Live RSS search is unavailable: {newsError}
        </p>
      )}
      {newsWarning && <p className="inline-notice">{newsWarning}</p>}
      <div className="search-results-layout">
        <div className="search-results">
          {sortedHits.map((hit) => (
            <article className="search-result-card" key={`${hit.type}-${hit.href}`}>
              {hit.external ? (
                <a
                  className="search-result-image search-entity-image"
                  href={hit.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open ${hit.title} at its source`}
                >
                  ↗
                </a>
              ) : (
                <div className="search-result-image search-entity-image" aria-hidden="true">↗</div>
              )}
              <div>
                <Eyebrow>{hit.type}</Eyebrow>
                {hit.external ? (
                  <a
                    className="search-result-title"
                    href={hit.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {hit.title}
                  </a>
                ) : (
                  <Link className="search-result-title" to={hit.href}>{hit.title}</Link>
                )}
                <div className="metadata">{hit.description}</div>
              </div>
              {hit.external ? (
                <a
                  className="button button-secondary"
                  href={hit.href}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Read ↗
                </a>
              ) : (
                <Link className="button button-secondary" to={hit.href}>
                  Explore ↗
                </Link>
              )}
            </article>
          ))}
          {hits.length === 0 && (
            <p className="empty-copy">
              {kind === "Conversations"
                ? "No conversations match this search."
                : kind === "Companies" || kind === "AI models"
                  ? `No ${kind.toLowerCase()} are indexed from the configured RSS feeds.`
                  : "No current RSS results match this search. Try another topic."}
            </p>
          )}
        </div>
        <aside className="search-side">
          <div className="rail-card">
            <Eyebrow>TOP FEED CATEGORIES</Eyebrow>
            {(rssNews?.trending_topics || []).map(({ name: item }) => (
              <button type="button" className="text-link-row" onClick={() => { setQuery(item); setSearchParams({ q: item }); }} key={item}>
                ↗ &nbsp; {item}
              </button>
            ))}
          </div>
          <div className="rail-card">
            <Eyebrow>RSS SOURCES</Eyebrow>
            {(rssNews?.sources || []).map((source) => (
              <div className="rail-list-row" key={source.name}>
                <span>{source.status === "ok" ? "●" : "!"}</span>
                {source.name}
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}

function LibraryPage() {
  const {
    user,
    savedIds,
    rssNews,
    newsLoading,
    readingHistory,
    readingHistoryLoading,
    notify,
  } = useSite();
  const {
    conversations,
    loading: conversationLoading,
  } = useConversationHistory(user, notify);
  const [activeTab, setActiveTab] = useState("Saved articles");
  const [filter, setFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("All categories");
  const saved = (rssNews?.articles || [])
    .filter((article) => savedIds.includes(article.id))
    .map(articleFromRss);
  const displayed = saved.filter((article) =>
    `${article.title} ${article.category}`.toLowerCase().includes(filter.toLowerCase()) &&
    (categoryFilter === "All categories" || article.category === categoryFilter),
  );
  const savedConversations = conversations.filter((conversation) =>
    conversation.saved &&
    `${conversation.title} ${conversation.messages.map((message) => message.text).join(" ")}`
      .toLowerCase()
      .includes(filter.toLowerCase()),
  );
  const displayedHistory = readingHistory.filter((entry) =>
    `${entry.title} ${entry.category} ${entry.source}`
      .toLowerCase()
      .includes(filter.toLowerCase()) &&
    (categoryFilter === "All categories" || entry.category === categoryFilter),
  );
  const filterCategories = [...new Set([
    ...categories,
    ...saved.map((article) => article.category),
    ...readingHistory.map((entry) => entry.category),
  ])].sort();

  return (
    <div className="library-page">
      <Eyebrow>02 / PERSONAL LIBRARY</Eyebrow>
      <h1 className="display-title">Your reading library</h1>
      <p className="page-description">Return to the reporting and research you want to keep.</p>
      <div className="tab-row">
        {["Saved articles", "Saved conversations", "Reading history"].map((tab) => (
          <button
            type="button"
            className={`filter-chip${activeTab === tab ? " selected" : ""}`}
            key={tab}
            onClick={() => setActiveTab(tab)}
          >
            {tab === "Saved articles"
              ? ` ${String(saved.length).padStart(2, "0")}`
              : tab === "Reading history"
                ? ` ${String(readingHistory.length).padStart(2, "0")}`
                : ""}
          </button>
        ))}
      </div>
      <div className="library-search-row">
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Search saved content…" aria-label="Search saved content" />
        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(event) => setCategoryFilter(event.target.value)}
          disabled={activeTab === "Saved conversations"}
        >
          <option>All categories</option>
          {filterCategories.map((category) => <option key={category}>{category}</option>)}
        </select>
      </div>
      <div className="library-layout">
        <div className="library-results">
          {activeTab === "Saved articles" && displayed.map((article) => (
            <article className="library-item" key={article.id}>
              <a className="library-thumb library-rss-thumb" href={article.sourceUrl} target="_blank" rel="noopener noreferrer">↗</a>
              <div className="library-item-copy">
                <Eyebrow>{article.category} · RSS</Eyebrow>
                <Link className="library-title" to={`/article/${article.id}`}>{article.title}</Link>
                <div className="metadata">{article.source} · {article.published}</div>
              </div>
              <BookmarkButton article={article} />
            </article>
          ))}
          {activeTab === "Saved conversations" && savedConversations.map((conversation) => (
            <Link
              className="library-item saved-conversation-item"
              key={conversation.id}
              to={`/assistant?conversation=${encodeURIComponent(conversation.id)}`}
            >
              <div className="library-item-copy">
                <Eyebrow>SAVED RESEARCH</Eyebrow>
                <span className="library-title">{conversation.title}</span>
                <span className="metadata">{conversation.messages.length} messages</span>
              </div>
              <span className="button button-secondary">Open ↗</span>
            </Link>
          ))}
          {activeTab === "Saved conversations" && savedConversations.length === 0 && (
            <div className="empty-state">
              <Eyebrow>{activeTab.toUpperCase()}</Eyebrow>
              <p>
                {!user
                  ? "Sign in to sync your saved conversations."
                  : conversationLoading
                    ? "Loading saved conversations from Firebase."
                    : filter
                      ? "No saved conversations match this search."
                      : "Save a conversation from the research desk to find it here."}
              </p>
              <Link className="button button-secondary" to="/assistant">Explore the research desk ↗</Link>
            </div>
          )}
          {activeTab === "Reading history" && displayedHistory.map((entry) => (
            <article className="library-item" key={entry.id}>
              <a
                className="library-thumb library-rss-thumb"
                href={entry.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${entry.title} at its publisher`}
              >
                ↗
              </a>
              <div className="library-item-copy">
                <Eyebrow>{entry.category} · {entry.source}</Eyebrow>
                <a className="library-title" href={entry.url} target="_blank" rel="noopener noreferrer">
                  {entry.title}
                </a>
                <div className="metadata">{formatNewsDate(entry.published)} · RSS</div>
              </div>
            </article>
          ))}
          {activeTab === "Reading history" && displayedHistory.length === 0 && (
            <div className="empty-state">
              <Eyebrow>READING HISTORY</Eyebrow>
              <p>
                {!user
                  ? "Sign in to save your reading history across sessions."
                  : readingHistoryLoading
                    ? "Loading your reading history from Firebase."
                    : filter
                      ? "No reading-history stories match your search."
                      : "Open an RSS story while signed in and it will appear here."}
              </p>
              <Link className="button button-secondary" to="/">Explore the latest ↗</Link>
            </div>
          )}
          {activeTab === "Saved articles" && displayed.length === 0 && (
            <div className="empty-state">
              <Eyebrow>{newsLoading ? "LOADING SAVED RSS STORIES" : "YOUR LIBRARY IS READY"}</Eyebrow>
              <p>{newsLoading
                ? "Checking currently available feed stories."
                : savedIds.length
                  ? "Some saved stories may have expired from the publishers’ current RSS feeds."
                  : "Bookmark a live RSS story to keep it close. Saved stories appear here while they remain in the feeds."}</p>
              <Link className="button button-secondary" to="/">Explore the latest ↗</Link>
            </div>
          )}
        </div>
        <aside className="library-side">
          <div className="rail-card">
            <Eyebrow>RSS COLLECTION</Eyebrow>
            <div className="library-side-title">Bookmarks store story IDs in your Firebase account.</div>
          </div>
          <div className="rail-card">
            <Eyebrow>AVAILABLE FEEDS</Eyebrow>
            {(rssNews?.sources || []).map((source) => (
              <div className="rail-list-row" key={source.name}>
                <span>{source.status === "ok" ? "●" : "!"}</span>
                {source.name}
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}

function SettingsPage() {
  const {
    user,
    notify,
    interests: savedInterests,
    personalized: savedPersonalized,
    theme,
    savePreferences,
    changeTheme,
  } = useSite();
  const navigate = useNavigate();
  const [tab, setTab] = useState("Profile");
  const [name, setName] = useState(user?.displayName || "Guest user");
  const [interests, setInterests] = useState(savedInterests);
  const [personalized, setPersonalized] = useState(savedPersonalized);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => setName(user?.displayName || "Guest user"), [user]);
  useEffect(() => {
    setInterests(savedInterests);
    setPersonalized(savedPersonalized);
  }, [savedInterests, savedPersonalized]);

  const save = async () => {
    if (!user || !db) {
      notify("Sign in and configure Firestore to save account settings.");
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 100) {
      notify("Enter a name between 1 and 100 characters.");
      return;
    }
    try {
      await setDoc(
        doc(db, "users", user.uid),
        { displayName: trimmedName, updatedAt: serverTimestamp() },
        { merge: true },
      );
      await updateProfile(user, { displayName: trimmedName });
      notify("Your settings have been saved.");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "save your account settings"));
    }
  };

  const saveNewsPreferences = async () => {
    try {
      await savePreferences(interests, personalized);
      notify("Your news preferences have been saved.");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "save your news preferences"));
    }
  };

  const submitProfile = (event: FormEvent) => {
    event.preventDefault();
    void save();
  };

  const resendVerification = async () => {
    if (!user) {
      notify("Sign in to verify your email address.");
      return;
    }
    try {
      await sendEmailVerification(user);
      notify("Verification email sent. Check your inbox.");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "send a verification email"));
    }
  };

  const changePassword = async () => {
    if (!auth || !user?.email) {
      notify("Sign in with an email address to reset your password.");
      return;
    }
    try {
      await sendPasswordResetEmail(auth, user.email);
      notify("Password reset instructions have been sent to your email.");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "send password reset instructions"));
    }
  };

  const removeInterest = (interest: string) => {
    setInterests((items) => items.includes(interest)
      ? items.filter((item) => item !== interest)
      : [...items, interest]);
  };

  const deleteAccount = async () => {
    if (!user || !auth) {
      notify("Sign in before deleting your account.");
      return;
    }
    if (deleteConfirmation !== "DELETE") {
      notify('Type DELETE to confirm permanent account deletion.');
      return;
    }

    setDeleting(true);
    try {
      const passwordProvider = user.providerData.some(
        (provider) => provider.providerId === "password",
      );
      const googleProvider = user.providerData.some(
        (provider) => provider.providerId === "google.com",
      );
      if (passwordProvider && user.email) {
        if (!deletePassword) throw new Error("Enter your current password to continue.");
        await reauthenticateWithCredential(
          user,
          EmailAuthProvider.credential(user.email, deletePassword),
        );
      } else if (googleProvider) {
        await reauthenticateWithPopup(user, new GoogleAuthProvider());
      } else {
        throw new Error("This sign-in method cannot re-verify your identity here.");
      }

      await user.getIdToken(true);
      await requestApi<{ status: string }>("/account", undefined, user, "DELETE");
      await signOut(auth);
      localStorage.removeItem(localSavedKey);
      localStorage.removeItem("techpulse.email");
      setDeleteDialogOpen(false);
      navigate("/");
      notify("Your account and associated Tensortimes data have been deleted.");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "delete your account"));
    } finally {
      setDeleting(false);
    }
  };

  const memberSince = user?.metadata.creationTime
    ? new Date(user.metadata.creationTime).toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      })
    : "Account date unavailable";

  return (
    <div className="settings-page">
      <Eyebrow>03 / PREFERENCES</Eyebrow>
      <h1 className="display-title">Account settings</h1>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Account setting sections">
          {["Profile", "Security", "News preferences", "Appearance", "Data & privacy"].map((item) => (
            <button className={tab === item ? "selected" : ""} type="button" onClick={() => setTab(item)} key={item}>{item}</button>
          ))}
        </nav>
        <div className="settings-sections">
          {tab === "Profile" && (
            <form className="settings-card stack-form" onSubmit={submitProfile}>
              <Eyebrow>PROFILE</Eyebrow>
              <h2>{user?.displayName ? user.displayName : "GU / Guest user"}</h2>
              <div className="metadata">MEMBER SINCE {memberSince.toUpperCase()}</div>
              <div className="settings-fields">
                <label>Full name<input value={name} maxLength={100} onChange={(event) => setName(event.target.value)} /></label>
                <label>Email<input value={user?.email || "Not signed in"} readOnly /></label>
              </div>
              <Button kind="primary" type="submit">Save changes</Button>
            </form>
          )}
          {tab === "Security" && (
            <section className="settings-card">
              <div className="settings-row">
                <div>
                  <Eyebrow>SECURITY</Eyebrow>
                  <strong>Password</strong>
                  <p className="muted-copy">
                    {user?.providerData.some((provider) => provider.providerId === "password")
                      ? "We’ll send a secure password-reset link to your account email."
                      : "Your password is managed by your sign-in provider."}
                  </p>
                </div>
                {user?.providerData.some((provider) => provider.providerId === "password") && (
                  <Button onClick={() => void changePassword()}>Send reset link</Button>
                )}
              </div>
              {user && !user.emailVerified && (
                <div className="settings-row">
                  <div>
                    <strong>Email verification</strong>
                    <p className="muted-copy">
                      Your email address is not yet verified. Verify it to protect your account.
                    </p>
                  </div>
                  <Button onClick={() => void resendVerification()}>Resend verification</Button>
                </div>
              )}
            </section>
          )}
          {tab === "News preferences" && (
            <section className="settings-card">
              <Eyebrow>TECHNOLOGY INTERESTS</Eyebrow>
              <div className="interest-list">
                {CANONICAL_NEWS_CATEGORIES.map((item) => (
                  <button
                    type="button"
                    className={`filter-chip${interests.includes(item) ? " selected" : ""}`}
                    onClick={() => removeInterest(item)}
                    key={item}
                  >
                    {item}
                  </button>
                ))}
              </div>
              <div className="settings-row">
                <span>Personalized For You feed</span>
                <Button
                  aria-pressed={personalized}
                  onClick={() => setPersonalized((value) => !value)}
                >
                  {personalized ? "Enabled" : "Disabled"}
                </Button>
              </div>
              <Button kind="primary" onClick={() => void saveNewsPreferences()}>
                Save preferences
              </Button>
            </section>
          )}
          {tab === "Appearance" && (
            <section className="settings-card">
              <Eyebrow>APPEARANCE</Eyebrow>
              <div className="settings-row">
                <span>Theme</span>
                <select
                  aria-label="Theme"
                  value={theme}
                  onChange={(event) => {
                    const nextTheme = event.target.value === "system" ? "system" : "dark";
                    void changeTheme(nextTheme);
                  }}
                >
                  <option value="dark">Dark</option>
                  <option value="system">System</option>
                </select>
              </div>
              <p className="muted-copy">Theme changes are saved automatically.</p>
            </section>
          )}
          {tab === "Data & privacy" && (
            <section className="settings-card">
              <Eyebrow>DATA &amp; PRIVACY</Eyebrow>
              <div className="settings-actions">
                <Button onClick={() => navigate("/assistant")}>Manage conversation history</Button>
                <Button
                  disabled={!user}
                  onClick={() => setDeleteDialogOpen(true)}
                >
                  Delete account
                </Button>
                {user && <Button onClick={() => auth && void signOut(auth)}>Sign out</Button>}
              </div>
              <p className="muted-copy">
                Account deletion permanently removes your Tensortimes profile, saved stories,
                conversations, reading history, AI usage records, editorial reports, and Firebase sign-in.
              </p>
            </section>
          )}
        </div>
      </div>
      {deleteDialogOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deleting) {
              setDeleteDialogOpen(false);
            }
          }}
        >
          <section
            className="modal-card stack-form"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-account-heading"
          >
            <Eyebrow>PERMANENT ACTION</Eyebrow>
            <h2 id="delete-account-heading">Delete your account?</h2>
            <p className="muted-copy">
              This permanently deletes your account data. To protect you, confirm your
              identity again and type DELETE below.
            </p>
            {user?.providerData.some((provider) => provider.providerId === "password") && (
              <label>
                Current password
                <input
                  type="password"
                  autoComplete="current-password"
                  value={deletePassword}
                  onChange={(event) => setDeletePassword(event.target.value)}
                />
              </label>
            )}
            <label>
              Type DELETE to confirm
              <input
                value={deleteConfirmation}
                onChange={(event) => setDeleteConfirmation(event.target.value)}
                autoComplete="off"
              />
            </label>
            <div className="modal-actions">
              <Button
                disabled={deleting}
                onClick={() => setDeleteDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                kind="primary"
                disabled={deleting || deleteConfirmation !== "DELETE"}
                onClick={() => void deleteAccount()}
              >
                {deleting ? "Deleting…" : "Permanently delete"}
              </Button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function BriefingPage() {
  const { rssNews, newsLoading, newsError, newsWarning } = useSite();
  const stories = rssNews?.articles.slice(0, 3) || [];
  const timeline = rssNews?.articles.slice(0, 10) || [];
  const edition = rssNews?.updated_at
    ? formatNewsDate(rssNews.updated_at)
    : new Date().toLocaleDateString().toUpperCase();

  return (
    <div className="briefing-page">
      <Eyebrow>LIVE RSS EDITION &nbsp; / &nbsp; {edition}</Eyebrow>
      <h1 className="display-title">Today’s live headlines</h1>
      <p className="page-description">A rolling briefing based on the latest stories available in the configured RSS feeds.</p>
      {newsError && <div className="inline-notice">News feeds could not be loaded: {newsError}</div>}
      {newsWarning && <div className="inline-notice">{newsWarning}</div>}
      <div className="briefing-layout">
        <div className="briefing-main">
          {newsLoading && <StoryGridSkeleton count={3} />}
          {stories.map((article) => (
            <RssStoryCard article={article} key={article.id} />
          ))}
          <section className="briefing-story timeline">
            <h2>Publisher timeline</h2>
            {timeline.map((article) => (
              <div className="timeline-row" key={article.id}>
                <Eyebrow>{formatNewsDate(article.published)}</Eyebrow>
                <Link to={`/article/${article.id}`}>{article.title}</Link>
              </div>
            ))}
          </section>
        </div>
        <aside className="rail-card trending-card">
          <Eyebrow>TOP FEED CATEGORIES</Eyebrow>
          {(rssNews?.trending_topics || []).map((topic, index) => (
            <Link className="trend-row" to={`/search?q=${encodeURIComponent(topic.name)}`} key={topic.name}>
              <span>{String(index + 1).padStart(2, "0")}</span>{topic.name} · {topic.count}
            </Link>
          ))}
          <div className="rule" />
          <Eyebrow>RSS SOURCES</Eyebrow>
          {(rssNews?.sources || []).map((source) => (
            <div className="rail-list-row" key={source.name}>
              <span>{source.status === "ok" ? "●" : "!"}</span>
              {source.name}
            </div>
          ))}
          <Link className="button button-secondary" to="/assistant">Ask AI about today ↗</Link>
        </aside>
      </div>
    </div>
  );
}

function ComparePage() {
  const { compareIds, setCompareIds, user, notify } = useSite();
  const { rssNews, newsLoading, newsError } = useSite();
  const [result, setResult] = useState("");
  const [sources, setSources] = useState<AiStreamSource[]>([]);
  const [loading, setLoading] = useState(false);
  const selected = compareIds
    .map((id) => rssNews?.articles.find((item) => item.id === id))
    .filter((item): item is RssNewsItem => Boolean(item));
  const options = (rssNews?.articles || [])
    .filter((article) => !compareIds.includes(article.id))
    .map(articleFromRss);

  const compare = async () => {
    if (!user) {
      notify("Sign in to compare stories with the AI assistant.");
      return;
    }
    if (!user.emailVerified) {
      notify("Verify your email address before using AI features.");
      return;
    }
    if (selected.length !== 2) {
      notify("Choose two stories to compare.");
      return;
    }
    setResult("");
    setSources([]);
    setLoading(true);
    try {
      await requestAiStream(
        "/assistant/compare/stream",
        { article_ids: selected.map((item) => item.id) },
        user,
        (event) => setSources(event.sources),
        (token) => setResult((current) => current + token),
      );
    } catch (error) {
      notify(
        error instanceof TypeError
          ? getNetworkErrorMessage("generate the comparison")
          : error instanceof Error
            ? error.message
            : "The comparison could not be generated. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  };

  const updateStory = (index: number, articleId: string) => {
    const next = [...compareIds];
    next[index] = articleId;
    setCompareIds(next);
    setResult("");
    setSources([]);
  };

  return (
    <div className="compare-page">
      <Eyebrow>RESEARCH / SIDE BY SIDE</Eyebrow>
      <h1 className="display-title">Compare two stories</h1>
      <p className="page-description">Compare the RSS summaries from two publishers. The original reports remain on their source websites.</p>
      {newsLoading && <p className="metadata">LOADING CURRENT RSS STORIES…</p>}
      {newsError && <p className="inline-notice">Could not load current stories: {newsError}</p>}
      <div className="compare-pair">
        {selected.length === 2 ? selected.map((article, index) => (
          <article className="compare-story" key={article.id}>
            {article.image
              ? <NewsImage src={article.image} alt={article.title} />
              : <div className="search-result-image search-entity-image" aria-hidden="true">↗</div>}
            <div>
              <Eyebrow>{article.category} · {article.source}</Eyebrow>
              <Link to={`/article/${article.id}`}>{article.title}</Link>
              <div className="metadata">{formatNewsDate(article.published)} · RSS</div>
              <label className="sr-only" htmlFor={`compare-${index}`}>Choose story {index + 1}</label>
              <select id={`compare-${index}`} value={article.id} onChange={(event) => updateStory(index, event.target.value)}>
                <option value={article.id}>{article.title}</option>
                {options.map((option) => <option value={option.id} key={option.id}>{option.title}</option>)}
              </select>
            </div>
          </article>
        )) : (
          <p className="empty-copy">Two current RSS stories are needed for comparison.</p>
        )}
      </div>
      {user && !user.emailVerified && <EmailVerificationGate />}
      <div className="compare-actions">
        <Button onClick={() => setCompareIds((rssNews?.articles || []).slice(0, 2).map((article) => article.id))}>Reset selection</Button>
        <Button kind="primary" onClick={() => void compare()} disabled={loading || Boolean(user && !user.emailVerified)}>
          {loading ? "Comparing…" : "Compare with AI ↗"}
        </Button>
      </div>
      <div className="rule compare-divider" />
      <section className="comparison-output">
        <Eyebrow>AI-GENERATED COMPARISON &nbsp; / &nbsp; TWO SOURCES</Eyebrow>
        <h2>{result ? "The reporting, side by side" : "Different bottlenecks, same constraint"}</h2>
        {result ? (
          <>
            <AiAnswer text={result} className="comparison-answer" />
            <Eyebrow>WHERE THE SOURCES COME FROM</Eyebrow>
            <div className="comparison-source-list">
              {sources.map((source, index) => (
                <a key={source.id} href={source.url || `/article/${source.id}`} target={source.url ? "_blank" : undefined} rel={source.url ? "noopener noreferrer" : undefined}>[{source.label || `${source.kind === "web" ? "WEB" : "RSS"} ${index + 1}`}] {source.title} ↗</a>
              ))}
            </div>
          </>
        ) : (
          <p className={loading ? "loading-line" : "empty-copy"}>
            {loading
              ? "GROQ IS COMPARING THE TWO REPORTS…"
              : "Select two current RSS stories and ask Groq to compare their published feed summaries."}
          </p>
        )}
        <div className="comparison-output-actions">
          <Link className="button button-secondary" to={selected[0] ? `/article/${selected[0].id}` : "/"}>View sources</Link>
          {selected[0] && <ReportButton articleId={selected[0].id} />}
        </div>
      </section>
    </div>
  );
}

function ReportButton({ articleId }: { articleId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Report incorrect information</Button>
      {open && <ReportDialog articleId={articleId} onClose={() => setOpen(false)} />}
    </>
  );
}

type AuthMode = "login" | "register" | "reset" | "sent";

function AuthPage({ mode }: { mode: AuthMode }) {
  const navigate = useNavigate();
  const { notify } = useSite();
  const [searchParams] = useSearchParams();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(searchParams.get("email") || localStorage.getItem("techpulse.email") || "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitLock = useRef(false);
  const [interests, setInterests] = useState(["AI Models", "Cloud"]);
  const [topics, setTopics] = useState(["Artificial Intelligence", "Cybersecurity"]);

  const toggle = (list: string[], setter: (value: string[]) => void, value: string) => {
    setter(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitLock.current) return;
    submitLock.current = true;
    setError("");
    setBusy(true);
    try {
      const firebaseAuth = requireFirebaseAuth();
      if (mode === "login") {
        const credential = await signInWithEmailAndPassword(firebaseAuth, email, password);
        if (remember) {
          localStorage.setItem("techpulse.email", email);
        } else {
          localStorage.removeItem("techpulse.email");
        }
        try {
          await ensureUserProfile(credential.user);
        } catch (profileError) {
          notify(getProfileSetupErrorMessage(profileError));
        }
        navigate("/");
      } else if (mode === "register") {
        if (!meetsPasswordPolicy(password)) {
          throw new Error("Meet every password requirement before creating your account.");
        }
        if (password !== confirm) throw new Error("Your passwords do not match.");
        const credential = await createUserWithEmailAndPassword(firebaseAuth, email, password);
        try {
          await updateProfile(credential.user, { displayName: name.trim() });
          await ensureUserProfile(
            credential.user,
            normalizeInterests([...interests, ...topics]),
          );
        } catch (profileError) {
          notify(getProfileSetupErrorMessage(profileError));
          navigate("/");
          return;
        }
        try {
          await sendEmailVerification(credential.user);
          notify("Account created. Check your email to verify your address.");
        } catch {
          notify("Account created.");
        }
        navigate("/");
      } else if (mode === "reset") {
        await sendPasswordResetEmail(firebaseAuth, email);
        navigate(`/reset/sent?email=${encodeURIComponent(email)}`);
      }
    } catch (submitError) {
      setError(getAccountErrorMessage(submitError));
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  };

  const googleSignIn = async () => {
    setError("");
    try {
      const credential = await signInWithPopup(requireFirebaseAuth(), new GoogleAuthProvider());
      try {
        await ensureUserProfile(credential.user);
      } catch (profileError) {
        notify(getProfileSetupErrorMessage(profileError));
      }
      navigate("/");
    } catch (signInError) {
      setError(getFirebaseErrorMessage(signInError, "sign in with Google"));
    }
  };

  const isRegister = mode === "register";
  const isReset = mode === "reset";
  const isSent = mode === "sent";
  const title = isRegister
    ? "Create your account"
    : isReset
      ? "Reset your password"
      : isSent
        ? "Check your inbox"
        : "Stay informed. Think ahead.";

  return (
    <main className="auth-page">
      <section className="auth-editorial">
        <Link to="/" className="auth-brand">
          <img src="/images/tensortimes-emblem.png" alt="" />
          TENSORTIMES <span>/ INTELLIGENCE DESK</span>
        </Link>
        <div className="auth-statement">
          <div className="gold-rule" />
          <Eyebrow>INDEPENDENT TECHNOLOGY INTELLIGENCE</Eyebrow>
          <h1>The signal<br />beneath the<br />noise.</h1>
          <p>Reporting and research for a world that doesn’t slow down.</p>
          <img src="/images/chip.png" alt="" />
        </div>
        <div className="auth-imprint metadata">THE DAILY EDITION &nbsp; / &nbsp; 01</div>
      </section>
      <section className="auth-panel">
        <form className="auth-form" onSubmit={submit}>
          <Eyebrow>
            {isRegister ? "02 / JOIN TENSORTIMES" : isReset || isSent ? "03 / ACCOUNT RECOVERY" : "01 / SUBSCRIBER ACCESS"}
          </Eyebrow>
          <h2>{title}</h2>
          <p className="muted-copy">
            {isRegister
              ? "Choose the topics you want to follow in your personal edition."
              : isReset
                ? "Enter the email address on your account. We’ll send a link to reset your password."
                : isSent
                  ? "If that email is registered, a reset link is on its way. Check your spam folder if it doesn’t arrive."
                  : "Sign in to read your briefing and pick up where you left off."}
          </p>
          <div className="rule" />
          {!isSent && (
            <>
              {isRegister && (
                <label className="field-label">
                  Full name
                  <input value={name} onChange={(event) => setName(event.target.value)} required autoComplete="name" />
                </label>
              )}
              <label className="field-label">
                Email address
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                />
              </label>
              {!isReset && (
                <label className="field-label">
                  Password
                  <span className="password-wrap">
                    <input
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      required
                      minLength={isRegister ? PASSWORD_MIN_LENGTH : undefined}
                      maxLength={isRegister ? PASSWORD_MAX_LENGTH : undefined}
                      autoComplete={isRegister ? "new-password" : "current-password"}
                    />
                    <button type="button" onClick={() => setShowPassword((value) => !value)}>
                      {showPassword ? "Hide" : "Show"}
                    </button>
                  </span>
                </label>
              )}
              {isRegister && (
                <>
                  <ul className="password-requirements" aria-label="Password requirements">
                    {getPasswordRequirements(password).map((requirement) => (
                      <li
                        className={requirement.met ? "requirement-met" : ""}
                        key={requirement.label}
                      >
                        <span aria-hidden="true">{requirement.met ? "✓" : "○"}</span>
                        {requirement.label}
                      </li>
                    ))}
                  </ul>
                  <label className="field-label">
                    Confirm password
                    <input
                      type="password"
                      value={confirm}
                      onChange={(event) => setConfirm(event.target.value)}
                      required
                      minLength={PASSWORD_MIN_LENGTH}
                      maxLength={PASSWORD_MAX_LENGTH}
                      autoComplete="new-password"
                    />
                  </label>
                  <TopicChoices title="TECHNOLOGY INTERESTS" options={["AI Models", "Open Source", "Cloud", "Hardware"]} selected={interests} onToggle={(value) => toggle(interests, setInterests, value)} />
                  <TopicChoices title="PREFERRED NEWS CATEGORIES" options={["Artificial Intelligence", "Software Development", "Cybersecurity", "Startups", "Science & Space"]} selected={topics} onToggle={(value) => toggle(topics, setTopics, value)} />
                </>
              )}
              {mode === "login" && (
                <div className="auth-options">
                  <label className="remember-option">
                    <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
                    Remember me
                  </label>
                  <Link to={`/reset?email=${encodeURIComponent(email)}`}>Forgot password?</Link>
                </div>
              )}
            </>
          )}
          {error && <div className="form-error" role="alert">{error}</div>}
          {!isSent && (
            <Button kind="primary" type="submit" disabled={busy}>
              {busy ? "Please wait…" : isRegister ? "Create account ↗" : isReset ? "Send reset link ↗" : "Sign in ↗"}
            </Button>
          )}
          {mode === "login" && (
            <Button onClick={() => void googleSignIn()}>G &nbsp; Continue with Google</Button>
          )}
          {isSent && (
            <>
              <Button kind="primary" onClick={() => navigate("/login")}>Back to sign in</Button>
              <Link className="auth-switch" to="/reset">Use a different email</Link>
            </>
          )}
          {isRegister && <Link className="auth-switch" to={`/login?email=${encodeURIComponent(email)}`}>Already have an account? Sign in</Link>}
          {mode === "login" && <Link className="auth-switch" to="/register">New to Tensortimes? Create an account</Link>}
          {isReset && <Link className="auth-switch" to="/login">← &nbsp; Back to sign in</Link>}
          {!firebaseConfigured && (
            <p className="config-note">
              Firebase sign-in is not configured yet. Add the web app values from your Firebase project to <code>frontend/.env.local</code>.
            </p>
          )}
        </form>
      </section>
    </main>
  );
}

function TopicChoices({
  title,
  options,
  selected,
  onToggle,
}: {
  title: string;
  options: string[];
  selected: string[];
  onToggle: (value: string) => void;
}) {
  return (
    <fieldset className="topic-choices">
      <legend className="eyebrow">{title}</legend>
      <div className="interest-list">
        {options.map((option) => (
          <button
            className={`filter-chip${selected.includes(option) ? " selected" : ""}`}
            key={option}
            type="button"
            aria-pressed={selected.includes(option)}
            onClick={() => onToggle(option)}
          >
            {option}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function EmailVerificationGate() {
  const { user, notify } = useSite();
  const [busy, setBusy] = useState(false);
  const [, setRefreshTick] = useState(0);

  if (!user || user.emailVerified) return null;

  const resend = async () => {
    setBusy(true);
    try {
      await sendEmailVerification(user);
      notify("Verification email sent. Check your inbox and spam folder.");
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "send a verification email"));
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    setBusy(true);
    try {
      await user.reload();
      await user.getIdToken(true);
      setRefreshTick((tick) => tick + 1);
      notify(
        user.emailVerified
          ? "Email verified. AI features are now unlocked."
          : "Your email is still unverified. Click the link in your inbox first.",
      );
    } catch (error) {
      notify(getFirebaseErrorMessage(error, "refresh your verification status"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="research-signin-note" role="status">
      <p>
        Verify your email address (<strong>{user.email}</strong>) to use AI features. Check your inbox or spam folder for the verification link.
      </p>
      <div className="verify-gate-actions">
        <Button onClick={() => void resend()} disabled={busy}>
          Resend verification email
        </Button>
        <Button kind="primary" onClick={() => void refresh()} disabled={busy}>
          I’ve verified — Refresh
        </Button>
      </div>
    </div>
  );
}

function LegalPage({ kind }: { kind: "privacy" | "terms" }) {
  const isPrivacy = kind === "privacy";
  return (
    <article className="article-page legal-page">
      <Link className="back-link" to="/">← Back to latest</Link>
      <Eyebrow>{isPrivacy ? "LEGAL / PRIVACY POLICY" : "LEGAL / TERMS OF SERVICE"}</Eyebrow>
      <h1 className="display-title">
        {isPrivacy ? "Privacy Policy" : "Terms of Service"}
      </h1>
      <div className="article-prose">
        {isPrivacy ? (
          <>
            <p>
              Tensortimes collects only the information needed to operate your account and reading workspace: your authentication identifier (email or Google account), display name, saved bookmarks, reading history, news preferences, and saved AI assistant conversations stored in Firebase Authentication and Cloud Firestore.
            </p>
            <p>
              When you use the AI Assistant, Story Comparison, or Content Moderation features, your prompt and selected RSS context are sent to our backend API and processed by Groq to generate moderated, source-grounded responses. Prompts and generated answers are screened against safety policies.
            </p>
            <p>
              You can permanently delete your account, Firestore profile, reading history, conversations, usage records, and submitted reports at any time from Account Settings → Data &amp; privacy.
            </p>
          </>
        ) : (
          <>
            <p>
              Tensortimes aggregates headlines and feed-provided excerpts from public RSS/Atom publishers and links directly to the original publisher websites. All original reporting, trademarks, and copyrights remain the property of their respective publishers.
            </p>
            <p>
              AI Assistant and Story Comparison outputs are generated automatically from supplied RSS excerpts and screened web citations. They may contain errors; always verify important claims against the cited primary sources.
            </p>
            <p>
              Do not use the service for unlawful activity, automated abuse, or attempts to bypass moderation or rate limits. Access is subject to a per-user daily AI request quota.
            </p>
          </>
        )}
      </div>
    </article>
  );
}

function LeadStorySkeleton() {
  return (
    <section className="lead-section" aria-hidden="true">
      <div className="section-rule-heading">
        <Eyebrow>01 / LATEST FROM THE FEEDS</Eyebrow>
      </div>
      <div className="lead-story rss-lead-story has-image skeleton-lead">
        <div className="lead-image skeleton-block skeleton-lead-image" />
        <div className="lead-copy">
          <div className="skeleton-block skeleton-line skeleton-line-short" />
          <div className="skeleton-block skeleton-line skeleton-line-title" />
          <div className="skeleton-block skeleton-line skeleton-line-title-short" />
          <div className="skeleton-block skeleton-line" />
        </div>
      </div>
    </section>
  );
}

function StoryGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="story-grid" aria-busy="true" aria-label="Loading stories">
      {Array.from({ length: count }, (_, index) => (
        <article className="story-card skeleton-card" key={index} aria-hidden="true">
          <div className="story-image skeleton-block" />
          <div className="skeleton-card-body">
            <div className="skeleton-block skeleton-line skeleton-line-short" />
            <div className="skeleton-block skeleton-line skeleton-line-title" />
            <div className="skeleton-block skeleton-line skeleton-line-title-short" />
            <div className="skeleton-block skeleton-line" />
          </div>
        </article>
      ))}
    </div>
  );
}

function IntroSplash() {
  const [videoDone, setVideoDone] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const fallback = window.setTimeout(() => setVideoDone(true), 10000);
    return () => window.clearTimeout(fallback);
  }, []);

  useEffect(() => {
    if (!videoDone || exiting) return;
    setExiting(true);
    const timer = window.setTimeout(() => setDismissed(true), 600);
    return () => window.clearTimeout(timer);
  }, [videoDone, exiting]);

  if (dismissed) return null;

  return (
    <div
      className={`intro-splash${exiting ? " is-exiting" : ""}`}
      aria-hidden={exiting}
    >
      <video
        className="intro-splash-video"
        src="/intro.mp4"
        autoPlay
        muted
        playsInline
        preload="auto"
        onEnded={() => setVideoDone(true)}
        onError={() => setVideoDone(true)}
      />
    </div>
  );
}

function NotFoundPage() {
  return (
    <section className="not-found">
      <Eyebrow>404 / PAGE NOT FOUND</Eyebrow>
      <h1 className="display-title">That signal got lost.</h1>
      <Link className="button button-primary" to="/">Return to the latest edition ↗</Link>
    </section>
  );
}

export default App;
