import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { PageHeader } from "../../components/PageHeader";
import { WORK_TYPE_LABELS } from "../../../../shared/commercial/constants";
import { CommercialAccess } from "./CommercialAccess";
import { CommercialTabs } from "./CommercialTabs";
import { commercialApi } from "./commercialApi";
import { COMMERCIAL_PROJECTS_KEY, addressLine } from "./commercialKeys";
import { ProjectForm } from "./ProjectForm";

/**
 * Commercial -> Projects (build plan M1). "New project" opens the one project form; each row opens its project; "Show archived"
 * lists archived projects, each with "Restore". Click path from the Dashboard: Commercial (menu), then this list.
 */
export function ProjectsPage() {
  return (
    <CommercialAccess>
      <ProjectsList />
    </CommercialAccess>
  );
}

function ProjectsList() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const { data: projects = [], isLoading, error } = useQuery({
    queryKey: [...COMMERCIAL_PROJECTS_KEY, { archived: showArchived }],
    queryFn: () => commercialApi.projects(showArchived),
  });

  const create = useMutation({
    mutationFn: commercialApi.createProject,
    onSuccess: (project) => {
      void queryClient.invalidateQueries({ queryKey: COMMERCIAL_PROJECTS_KEY });
      navigate(`/commercial/projects/${project.id}`);
    },
  });
  const restore = useMutation({
    mutationFn: (id: string) => commercialApi.restoreProject(id),
    onSuccess: () => {
      setRestoreError(null);
      void queryClient.invalidateQueries({ queryKey: COMMERCIAL_PROJECTS_KEY });
    },
    onError: (err) => setRestoreError((err as Error).message),
  });

  return (
    <div className="space-y-5 pb-24">
      <PageHeader
        title="Commercial"
        subtitle="Commercial projects and the drawings, specs and quotes for each."
        actions={
          <button className="btn btn-primary" type="button" onClick={() => setCreating(true)} disabled={creating}>
            New project
          </button>
        }
      />

      <CommercialTabs />

      {creating && (
        <ProjectForm
          project={null}
          saving={create.isPending}
          error={create.error ? (create.error as Error).message : null}
          onSave={(input) => create.mutate(input)}
          onCancel={() => { create.reset(); setCreating(false); }}
        />
      )}

      <section className="card p-4" aria-label="Projects">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{showArchived ? "Archived projects" : "Projects"}</h2>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Show archived
          </label>
        </div>

        {isLoading && <p className="text-sm text-rce-muted">Loading…</p>}
        {error ? <p className="text-sm text-red-600" role="alert">{(error as Error).message}</p> : null}
        {restoreError && <p className="mb-2 text-sm text-red-600" role="alert">{restoreError}</p>}

        {!isLoading && !error && projects.length === 0 && (
          <p className="text-sm text-rce-muted">
            {showArchived ? "No archived projects." : 'No projects yet. Click "New project" to start one.'}
          </p>
        )}

        <ul className="divide-y divide-rce-border">
          {projects.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <Link to={`/commercial/projects/${p.id}`} className="min-w-0 flex-1 hover:underline" aria-label={`Open ${p.name}`}>
                <span className="block truncate font-medium">{p.name}</span>
                <span className="block truncate text-xs text-rce-muted">
                  {[addressLine(p), WORK_TYPE_LABELS[p.workType], p.fileCount != null ? `${p.fileCount} ${p.fileCount === 1 ? "file" : "files"}` : null]
                    .filter(Boolean).join(" · ")}
                </span>
              </Link>
              {showArchived && (
                <button
                  className="btn btn-secondary"
                  type="button"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate(p.id)}
                  aria-label={`Restore ${p.name}`}
                >
                  Restore
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
