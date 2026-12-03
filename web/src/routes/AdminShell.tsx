// Admin surfaces reserved for an IAM REST surface that is not
// yet registered server-side — there is nothing to fetch, so these shells
// perform no calls and carry that truth instead of fake data.
function AdminShell({ title, what }: { title: string; what: string }) {
  return (
    <section aria-labelledby="admin-title" className="page">
      <h1 id="admin-title">{title}</h1>
      <p className="muted">
        Reserved surface: the IAM REST is specified but not yet registered server-side, so this page fetches
        nothing and displays no data.
      </p>
      <p>When the surface lands, this page shows: {what}.</p>
    </section>
  );
}

export function AdminProjectsPage() {
  return <AdminShell title="Projects admin" what="project CRUD (create, list, delete) scoped to the selected workspace" />;
}

export function AdminUsersPage() {
  return (
    <AdminShell
      title="Users and groups"
      what="users and groups (read) with JIT status, role bindings, and custom roles; group membership applies at next login"
    />
  );
}

export function AdminServiceAccountsPage() {
  return (
    <AdminShell
      title="Service accounts"
      what="service accounts and API tokens — create, rotate, revoke; token values are revealed exactly once"
    />
  );
}
