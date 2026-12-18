import { IntentPrefetchLink } from '@/components/ui/IntentPrefetchLink';

export function DisplayName({
  userId,
  displayName,
  isCurrentUserAgent,
  className,
}: {
  userId: string;
  displayName: string;
  isCurrentUserAgent: boolean;
  className?: string;
}) {
  if (isCurrentUserAgent) {
    return (
      <IntentPrefetchLink
        href={`/agent/users/${userId}`}
        className={className ?? 'text-blue-600 hover:text-blue-800 hover:underline'}
      >
        {displayName}
      </IntentPrefetchLink>
    );
  }

  return <span className={className}>{displayName}</span>;
}
