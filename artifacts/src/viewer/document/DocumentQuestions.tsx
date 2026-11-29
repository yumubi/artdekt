import * as stylex from '@stylexjs/stylex';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  type AskSummary,
  type FeedbackConnection,
  FeedbackError,
  type LocalQuestionRecipient,
  type QuestionItem,
  type QuestionMutation,
} from '../feedback/api';
import { useOptionalFeedbackApi } from '../feedback/FeedbackProvider';
import { styles as feedback } from '../feedback/styles';
import { useTranslation } from '../i18n';

interface QuestionStore {
  asks: AskSummary | null;
  /** A card whose answer is not yet saved, or whose question is still loading, holds the page. */
  block: (id: string, blocked: boolean) => void;
  connections: FeedbackConnection[];
  failed: boolean;
  getAssetsRevision: () => string | undefined;
  getViewVersion: () => string | null;
  items: QuestionItem[];
  localRecipients: LocalQuestionRecipient[];
  mutate: (mutation: QuestionMutation) => Promise<void>;
  refresh: () => Promise<void>;
  register: () => () => void;
  /** Submit every saved answer, or withdraw the page's last submission. */
  submitPage: () => Promise<void>;
  withdrawPage: () => Promise<void>;
}
const Context = createContext<QuestionStore | null>(null);

export function DocumentQuestions({
  artifact,
  children,
  getAssetsRevision,
  getViewVersion,
}: {
  artifact: string | null;
  children: ReactNode;
  getAssetsRevision: () => string | undefined;
  getViewVersion: () => string | null;
}) {
  const api = useOptionalFeedbackApi(artifact);
  const [count, setCount] = useState(0);
  const [items, setItems] = useState<QuestionItem[]>([]);
  const [asks, setAsks] = useState<AskSummary | null>(null);
  const [blocked, setBlocked] = useState<ReadonlySet<string>>(new Set());
  const [connections, setConnections] = useState<FeedbackConnection[]>([]);
  const [localRecipients, setLocalRecipients] = useState<LocalQuestionRecipient[]>([]);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  const register = useCallback(() => {
    setCount((n) => n + 1);
    return () => setCount((n) => n - 1);
  }, []);
  const refresh = useCallback(async () => {
    if (!api) return;
    const request = ++revision.current;
    try {
      const snapshot = await api.questions();
      if (request !== revision.current) return;
      setItems(snapshot.items);
      setAsks(snapshot.asks ?? null);
      setConnections(snapshot.connections);
      setLocalRecipients(snapshot.localRecipients ?? []);
      setFailed(false);
    } catch {
      if (request === revision.current) setFailed(true);
    }
  }, [api]);
  useEffect(() => {
    if (!api || !count) return;
    void refresh();
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 5000);
    window.addEventListener('focus', refresh);
    return () => {
      ++revision.current;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, [api, count, refresh]);
  const mutate = async (mutation: QuestionMutation) => {
    if (!api) throw new Error('feedback unavailable');
    const { item } = await api.answerQuestion(mutation);
    ++revision.current;
    setItems((old) => [...old.filter((entry) => entry.id !== item.id), item]);
    setFailed(false);
    // Saving a draft changes the counts on the submit bar.
    if (mutation.action !== 'decide') void refresh();
  };
  const page = async (work: () => Promise<{ items: QuestionItem[]; asks: AskSummary }>) => {
    const result = await work();
    ++revision.current;
    setItems(result.items);
    setAsks(result.asks);
    setFailed(false);
  };
  const block = useCallback((id: string, value: boolean) => {
    setBlocked((old) => {
      if (old.has(id) === value) return old;
      const next = new Set(old);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const store: QuestionStore | null = api
    ? {
        asks,
        block,
        items,
        connections,
        localRecipients,
        failed,
        getAssetsRevision,
        getViewVersion,
        register,
        refresh,
        mutate,
        submitPage: () =>
          page(() =>
            api.submitAsks(
              Object.fromEntries(
                items.filter((item) => item.draft).map((item) => [item.id, item.version]),
              ),
            ),
          ),
        withdrawPage: () => page(() => api.withdrawAsks()),
      }
    : null;
  return (
    <Context value={store}>
      {children}
      {store && count > 0 && <AskBar blocked={blocked.size > 0} store={store} />}
    </Context>
  );
}

const barStyles = stylex.create({
  bar: { marginBlock: 24, display: 'grid', gap: 8, justifyItems: 'start' },
});

/** One submission for every answered question on the page; the page's only way to send answers. */
function AskBar({ blocked, store }: { blocked: boolean; store: QuestionStore }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const { asks } = store;
  if (!asks || (!asks.draft && !asks.submitted)) return null;
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    try {
      await work();
    } catch (error) {
      setNotice(
        error instanceof FeedbackError && error.status === 409
          ? 'question.changed'
          : 'question.failed',
      );
      await store.refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div contentEditable={false} data-ask-bar="" {...stylex.props(barStyles.bar, feedback.row)}>
      {asks.draft > 0 && (
        <button
          type="button"
          {...stylex.props(feedback.button, feedback.primary)}
          disabled={busy || blocked}
          onClick={() => void run(store.submitPage)}
        >
          {t('question.submitAll', { count: asks.draft })}
        </button>
      )}
      {asks.submitted > 0 && <span role="status">{t('question.pageSubmitted')}</span>}
      {asks.withdrawable && (
        <button
          type="button"
          {...stylex.props(feedback.button)}
          disabled={busy}
          onClick={() => void run(store.withdrawPage)}
        >
          {t('question.withdraw')}
        </button>
      )}
      {blocked && asks.draft > 0 && <span role="status">{t('question.saveFirst')}</span>}
      {notice && <span role="status">{t(notice)}</span>}
    </div>
  );
}

export function useDocumentQuestions() {
  const store = useContext(Context);
  const register = store?.register;
  useEffect(() => register?.(), [register]);
  return store;
}
