import { CircleAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Button } from './ui/button';

export function ErrorNotice({ error, title = 'This step could not be completed', onRetry }: { error: Error; title?: string; onRetry?: () => void }) {
  return <Alert variant="destructive"><CircleAlert aria-hidden="true" /><AlertTitle>{title}</AlertTitle><AlertDescription><p>{error.message}</p>
    {onRetry && <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>}</AlertDescription></Alert>;
}
