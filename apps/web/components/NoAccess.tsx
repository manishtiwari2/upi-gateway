import { EmptyState } from './EmptyState';

/** Shown instead of a page the signed-in role may not use. (The API refuses the same requests too.) */
export function NoAccess({ what }: { what: string }) {
  return (
    <EmptyState title="You do not have access to this page">
      Your role cannot manage {what}. Ask an owner of this business if you need it.
    </EmptyState>
  );
}
