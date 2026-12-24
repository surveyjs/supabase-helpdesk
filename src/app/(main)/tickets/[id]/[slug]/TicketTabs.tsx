'use client';

import { useState } from 'react';
import scrollbarStyles from '@/styles/ThinScrollbar.module.css';

type TabId = 'thread' | 'notes' | 'logs';

export function TicketTabs({
  threadContent,
  notesContent,
  logsContent,
  noteCount,
  logCount,
}: {
  threadContent: React.ReactNode;
  notesContent?: React.ReactNode;
  logsContent?: React.ReactNode;
  noteCount?: number;
  logCount?: number;
}) {
  const hasNotes = !!notesContent;
  const hasLogs = !!logsContent;

  // Always call useState at top level (React Hooks Rule)
  const [activeTab, setActiveTab] = useState<TabId>('thread');

  // If no secondary tabs, render content directly without a tab bar.
  if (!hasNotes && !hasLogs) {
    return <div>{threadContent}</div>;
  }

  return (
    <div data-testid="ticket-tabs">
      <div className={`mb-4 overflow-x-auto ${scrollbarStyles.thinScrollbar}`}>
        <div className="flex w-max min-w-full border-b border-gray-200" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'thread'}
            onClick={() => setActiveTab('thread')}
            className={`shrink-0 whitespace-nowrap px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
              activeTab === 'thread'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
            }`}
            data-testid="thread-tab"
          >
            Conversation
          </button>
          {hasNotes && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notes'}
              onClick={() => setActiveTab('notes')}
              className={`shrink-0 whitespace-nowrap px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
                activeTab === 'notes'
                  ? 'border-amber-600 text-amber-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
              data-testid="notes-tab"
            >
              <span className="inline-flex items-center gap-1.5">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-3.5 w-3.5"
                >
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
                <span>Internal notes</span>
                {(noteCount ?? 0) > 0 && (
                  <span
                    data-testid="notes-count-badge"
                    className="inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-medium bg-white text-amber-700"
                  >
                    {noteCount}
                  </span>
                )}
              </span>
            </button>
          )}
          {hasLogs && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'logs'}
              onClick={() => setActiveTab('logs')}
              className={`shrink-0 whitespace-nowrap px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
                activeTab === 'logs'
                  ? 'border-gray-600 text-gray-700'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
              data-testid="logs-tab"
            >
              Logs
              <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-medium bg-white text-gray-600">
                {logCount ?? 0}
              </span>
            </button>
          )}
        </div>
      </div>

      <div role="tabpanel">
        {activeTab === 'thread' && threadContent}
        {activeTab === 'notes' && notesContent}
        {activeTab === 'logs' && logsContent}
      </div>
    </div>
  );
}
