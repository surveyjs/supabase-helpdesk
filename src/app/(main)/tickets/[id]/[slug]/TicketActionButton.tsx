'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { ActionContainer } from 'survey-core';
import { SurveyThemeScope } from '@/components/features/survey/SurveyThemeScope';

// Standalone SurveyJS actions generate different DOM IDs on the server and client.
const SurveyActionBar = dynamic(
  () => import('survey-react-ui').then(({ SurveyActionBar }) => SurveyActionBar),
  { ssr: false },
);

export function TicketActionButton({ title, onAction }: { title: string; onAction: () => void }) {
  const [bar] = useState(() => {
    const model = new ActionContainer();
    model.addAction({
      id: 'ticket-action',
      title,
      css: 'w-full',
      innerCss: 'w-full box-border!',
      appearance: { style: 'neutral', size: 'x-small', mode: 'secondary' },
    });
    return model;
  });

  useEffect(() => {
    const action = bar.getActionById('ticket-action');
    action.title = title;
    action.action = onAction;
  }, [bar, title, onAction]);

  return (
    <SurveyThemeScope>
      <SurveyActionBar model={bar} />
    </SurveyThemeScope>
  );
}
