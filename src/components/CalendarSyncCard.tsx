import { useCallback, useEffect, useState } from 'react';
import { Calendar, Copy, Download, ExternalLink, RefreshCw, ShieldOff, Check } from 'lucide-react';
import { api } from '../lib/api';

interface FeedStatus {
  active: boolean;
  feed: {
    id: string;
    label: string;
    created_at: string;
    last_used_at: string | null;
  } | null;
}

export function CalendarSyncCard({
  onToast,
  nextClassTitle,
}: {
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
  nextClassTitle?: string;
}) {
  const [status, setStatus] = useState<FeedStatus>({ active: false, feed: null });
  const [feedPath, setFeedPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const data = await api<FeedStatus>('/calendar/token');
      setStatus(data);
    } catch {
      // Ignore silently if unauthenticated
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://www.edunexa.dev';
  const fullHttpsUrl = feedPath ? `${origin}${feedPath}` : '';
  const webcalUrl = fullHttpsUrl ? fullHttpsUrl.replace(/^https?:\/\//i, 'webcal://') : '';
  const googleSubscribeUrl = webcalUrl
    ? `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcalUrl)}`
    : '';

  async function rotateToken() {
    setLoading(true);
    try {
      const res = await api<{ feedPath: string; message: string }>('/calendar/token/rotate', {
        method: 'POST',
        body: JSON.stringify({ label: 'EduNexa Schedule' }),
      });
      setFeedPath(res.feedPath);
      onToast('success', res.message);
      await loadStatus();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to generate calendar feed link.');
    } finally {
      setLoading(false);
    }
  }

  async function revokeToken() {
    setLoading(true);
    try {
      const res = await api<{ message: string }>('/calendar/token', { method: 'DELETE' });
      setFeedPath('');
      onToast('info', res.message);
      await loadStatus();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to revoke calendar feed.');
    } finally {
      setLoading(false);
    }
  }

  async function copyUrl() {
    if (!fullHttpsUrl) return;
    try {
      await navigator.clipboard.writeText(fullHttpsUrl);
      setCopied(true);
      onToast('success', 'Private calendar feed URL copied.');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      onToast('info', 'Copy the URL manually from the field below.');
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-blue-50 dark:bg-blue-950/60 p-2 text-blue-600 dark:text-blue-400 shrink-0">
            <Calendar className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Sync with Google &amp; Apple Calendar</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Subscribe to your live classes, weekly timetable, and assignment deadlines via a private revocable feed (.ics / webcal://).
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={rotateToken}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {status.active || feedPath ? 'Rotate Feed Link' : 'Generate Sync Link'}
          </button>
          {(status.active || feedPath) && (
            <button
              type="button"
              disabled={loading}
              onClick={revokeToken}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-60"
            >
              <ShieldOff className="h-3.5 w-3.5" /> Revoke
            </button>
          )}
        </div>
      </div>

      {status.active && !feedPath && (
        <p className="text-xs text-slate-600 dark:text-slate-400 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 px-3.5 py-2.5">
          An active private calendar subscription exists (created {status.feed?.created_at?.slice(0, 10)}
          {status.feed?.last_used_at ? `, last synced ${status.feed.last_used_at.slice(0, 16)}` : ''}). For security, full feed links are shown once — click{' '}
          <strong>Rotate Feed Link</strong> to create a new link and invalidate the previous one.
        </p>
      )}

      {feedPath && (
        <div className="space-y-3 rounded-xl bg-blue-50/50 dark:bg-slate-800/60 border border-blue-200 dark:border-slate-700 p-4">
          <div className="flex flex-wrap gap-2">
            <a
              href={googleSubscribeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Add to Google Calendar
            </a>
            <a
              href={webcalUrl}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Calendar className="h-3.5 w-3.5" /> Subscribe in Apple Calendar
            </a>
            <a
              href={fullHttpsUrl}
              download="edunexa-schedule.ics"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" /> Download .ics File
            </a>
          </div>

          <div className="flex items-center gap-2">
            <input
              readOnly
              value={fullHttpsUrl}
              className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 font-mono text-[11px] text-slate-700 dark:text-slate-200"
              aria-label="Private calendar subscription URL"
            />
            <button
              type="button"
              onClick={copyUrl}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Treat this URL like a password — anyone with it can read your schedule{nextClassTitle ? ` including ${nextClassTitle}` : ''}. Rotate or revoke it anytime.
          </p>
        </div>
      )}
    </div>
  );
}
