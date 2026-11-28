// Kept in the main bundle (it is tiny) so the very first wait can show it too, before the app's own code arrives.

// First visit on this device (nothing cached yet): the outline of the app instead of a line of
// text, so the wait reads as progress and nothing jumps when the data arrives.
export function AppSkeleton({ label }: { label: string }) {
  const bars = (n: number, cls: string) => Array.from({ length: n }, (_, i) => <i key={i} className={`sk ${cls}`} />);
  return <div className="app-skeleton" role="status" aria-busy="true">
    <span className="sk-label">{label}</span>
    <div className="sk-side" aria-hidden="true"><i className="sk sk-logo" />{bars(9, "sk-nav")}</div>
    <div className="sk-main" aria-hidden="true">
      <i className="sk sk-search" /><i className="sk sk-title" /><i className="sk sk-text" />
      <div className="sk-tasks">{bars(4, "sk-task")}</div>
      <div className="sk-cards">{bars(3, "sk-card")}</div>
      <div className="sk-panel">{[0, 1, 2].map((i) => <div key={i} className="sk-row"><i className="sk sk-avatar" /><i className="sk sk-line" /></div>)}</div>
    </div>
  </div>;
}
