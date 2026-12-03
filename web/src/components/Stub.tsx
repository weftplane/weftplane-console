export function Stub({ route, section }: { route: string; section: string }) {
  return (
    <section aria-labelledby="stub-title" className="stub">
      <h1 id="stub-title">Reserved route</h1>
      <p>
        <code>{route}</code> ({section}) is not built yet. The route shape is
        reserved; the page ships in a later release.
      </p>
    </section>
  );
}
