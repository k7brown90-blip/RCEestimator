import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import { PageHeader } from "../../components/PageHeader";
import { WORK_TYPE_LABELS } from "../../../../shared/commercial/constants";
import { CommercialAccess } from "./CommercialAccess";
import { commercialApi, type ComProjectInput, type ComProjectView } from "./commercialApi";
import { COMMERCIAL_PROJECTS_KEY, addressLine, historyKey, projectKey } from "./commercialKeys";
import { FilesPanel } from "./FilesPanel";
import { HistoryPanel } from "./HistoryPanel";
import { ProjectForm } from "./ProjectForm";

/**
 * One commercial project: its facts, "Edit", "Archive project" (or "Restore project" when archived), the files with the one
 * "Upload files" control, and the History panel. Click path from the Dashboard: Commercial (menu) -> the project's row.
 */
export function ProjectPage() {
  return (
    <CommercialAccess>
      <ProjectView />
    </CommercialAccess>
  );
}

function ProjectView() {
  const { projectId = "" } = useParams();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);

  const { data: project, isLoading, error } = useQuery({
    queryKey: projectKey(projectId),
    queryFn: () => commercialApi.project(projectId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
    void queryClient.invalidateQueries({ queryKey: historyKey(projectId) });
    void queryClient.invalidateQueries({ queryKey: COMMERCIAL_PROJECTS_KEY });
  };

  const update = useMutation({
    mutationFn: (input: ComProjectInput) => commercialApi.updateProject(projectId, input),
    onSuccess: () => { setEditing(false); refresh(); },
  });
  const setArchived = useMutation({
    mutationFn: (archive: boolean) => (archive ? commercialApi.archiveProject(projectId) : commercialApi.restoreProject(projectId)),
    onSuccess: refresh,
  });

  const archive = () => {
    if (window.confirm("Archive this project? It leaves the Projects list; \"Show archived\" brings it back.")) setArchived.mutate(true);
  };

  if (isLoading) return <p className="text-sm text-rce-muted">Loading…</p>;
  if (error || !project) {
    return <p className="text-sm text-red-600" role="alert">{(error as Error | null)?.message ?? "That project was not found."}</p>;
  }
  const archived = project.status === "ARCHIVED";

  return (
    <div className="space-y-5 pb-24">
      <PageHeader
        title={project.name}
        subtitle={addressLine(project) || "No address yet"}
        backTo="/commercial"
        backLabel="Projects"
        actions={
          <>
            <button className="btn btn-secondary" type="button" onClick={() => setEditing(true)} disabled={editing}>Edit</button>
            {archived ? (
              <button className="btn btn-primary" type="button" onClick={() => setArchived.mutate(false)} disabled={setArchived.isPending}>
                Restore project
              </button>
            ) : (
              <button className="btn btn-danger" type="button" onClick={archive} disabled={setArchived.isPending}>Archive project</button>
            )}
          </>
        }
      />

      {archived && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          This project is archived. It is out of the Projects list; click "Restore project" to bring it back.
        </p>
      )}
      {setArchived.error && <p className="text-sm text-red-600" role="alert">{(setArchived.error as Error).message}</p>}

      {editing ? (
        <ProjectForm
          project={project}
          saving={update.isPending}
          error={update.error ? (update.error as Error).message : null}
          onSave={(input) => update.mutate(input)}
          onCancel={() => { update.reset(); setEditing(false); }}
        />
      ) : (
        <Facts project={project} />
      )}

      <FilesPanel projectId={project.id} archived={archived} />
      <HistoryPanel projectId={project.id} />
    </div>
  );
}

function Facts({ project }: { project: ComProjectView }) {
  const rows: Array<[string, string | null]> = [
    ["Work type", WORK_TYPE_LABELS[project.workType]],
    ["Owner", project.ownerName],
    ["Architect", project.architectName],
    ["Occupancy note", project.occupancyNote],
    ["Notes", project.notes],
  ];
  return (
    <section className="card p-4" aria-label="Project details">
      <h2 className="text-lg font-semibold">Details</h2>
      <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm md:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className={label === "Notes" ? "md:col-span-2" : undefined}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-rce-muted">{label}</dt>
            <dd className="whitespace-pre-wrap">{value || "—"}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-rce-muted">Started by {project.createdBy} · {new Date(project.createdAt).toLocaleDateString()}</p>
    </section>
  );
}
