'use client';

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import dynamic from 'next/dynamic';
import { useFormStatus } from 'react-dom';
import { ActionContainer } from 'survey-core';
import { SurveyThemeScope } from '@/components/features/survey/SurveyThemeScope';
import { followTicket, unfollowTicket } from '@/lib/actions/tickets';

// Standalone SurveyJS actions generate different DOM IDs on the server and client.
const SurveyActionBar = dynamic(
  () => import('survey-react-ui').then((module) => module.SurveyActionBar),
  { ssr: false },
);

function SubscriptionButton({ isFollowing, formRef }: {
  isFollowing: boolean;
  formRef: RefObject<HTMLFormElement | null>;
}) {
  const { pending } = useFormStatus();
  const id = useId();
  const followIcon = id + '-follow';
  const unfollowIcon = id + '-unfollow';
  const [bar] = useState(() => {
    const model = new ActionContainer();
    model.addAction({
      id: 'ticket-subscription',
      title: isFollowing ? 'Unfollow this ticket' : 'Follow this ticket',
      iconName: isFollowing ? unfollowIcon : followIcon,
      css: 'w-full',
      innerCss: 'w-full box-border!',
      appearance: { style: 'neutral', size: 'x-small', mode: 'secondary' },
    });
    return model;
  });

  useEffect(() => {
    const action = bar.getActionById('ticket-subscription');
    action.title = pending ? 'Saving…' : isFollowing ? 'Unfollow this ticket' : 'Follow this ticket';
    action.iconName = isFollowing ? unfollowIcon : followIcon;
    action.enabled = !pending;
    action.action = () => formRef.current?.requestSubmit();
  }, [bar, followIcon, formRef, isFollowing, pending, unfollowIcon]);

  return (
    <SurveyThemeScope>
      <svg className="absolute size-0" aria-hidden="true" focusable="false">
        <symbol id={'icon-' + followIcon} viewBox="0 0 24 24">
          <path fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" d="M10 21h4m-10-4 1.4-1.4C7.2 13.8 8 11 8 8a4 4 0 1 1 8 0c0 3 .8 5.8 2.6 7.6L20 17H4Z" />
        </symbol>
        <symbol id={'icon-' + unfollowIcon} viewBox="0 0 24 24">
          <path fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" d="m3 3 18 18M10 21h4m-7-7c.5-1.2 1-3.1 1-6m1-3a4 4 0 0 1 7 3c0 3 .5 5.1 1.5 6.5M14 17H4l1.5-1.5" />
        </symbol>
      </svg>
      <SurveyActionBar model={bar} />
    </SurveyThemeScope>
  );
}

export function TicketSubscriptionForm({ ticketId, isFollowing }: { ticketId: number; isFollowing: boolean }) {
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <section aria-labelledby="ticket-subscription-heading" className="space-y-2">
      <h3 id="ticket-subscription-heading" className="text-sm font-semibold text-gray-800">Notifications</h3>
      <form ref={formRef} action={isFollowing ? unfollowTicket : followTicket}>
        <input type="hidden" name="ticket_id" value={ticketId} />
        <SubscriptionButton isFollowing={isFollowing} formRef={formRef} />
      </form>
      <p className="text-xs text-gray-500" aria-live="polite">
        {isFollowing ? 'You’re subscribed to updates on this ticket.' : 'You’re not subscribed to updates on this ticket.'}
      </p>
    </section>
  );
}
